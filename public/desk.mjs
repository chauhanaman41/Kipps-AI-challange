let deskToken = "";
let currentPage = 1;
let selectedTicket = "";
let currentPacket = null;
let latestQueue = null;
let refreshTimer = null;
let pendingFailedCommand = null;
let activeFlowState = null;

const el = (id) => document.getElementById(id);

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function addTextEl(parent, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  parent.appendChild(node);
  return node;
}

function formatISTShort(isoStr) {
  if (!isoStr) return "—";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true
  }).format(d) + " IST";
}

function formatCountdown(dueIso, nowIso, overdue) {
  if (!dueIso) return overdue > 0 ? "PERSISTENT OVERDUE" : "No timer";
  const diffMs = Date.parse(dueIso) - Date.parse(nowIso);
  if (diffMs <= 0 || overdue > 0) {
    const mins = Math.max(0, Math.round(Math.abs(diffMs) / 60000));
    return `OVERDUE (${mins}m)`;
  }
  const mins = Math.floor(diffMs / 60000);
  return `Due in ${mins}m (${formatISTShort(dueIso)})`;
}

async function apiFetch(path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (deskToken) {
    headers.Authorization = `Bearer ${deskToken}`;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(path, {
    ...options,
    headers,
    cache: "no-store"
  });
  const data = await res.json().catch(() => ({ error: "UNAVAILABLE" }));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data.error || "ERROR";
    throw err;
  }
  return data;
}

function setBannerError(msg) {
  const banner = el("errorBanner");
  if (!msg) {
    banner.classList.add("hidden");
    banner.textContent = "";
  } else {
    banner.textContent = msg;
    banner.classList.remove("hidden");
  }
}

function setOfflineState(offline) {
  const conn = el("connStatus");
  if (offline) {
    conn.textContent = "OFFLINE";
    conn.className = "pill pill-danger";
  } else {
    conn.textContent = "CONNECTED";
    conn.className = "pill pill-ok";
  }
}

function renderQueue(data) {
  latestQueue = data;
  setOfflineState(false);
  setBannerError("");

  const modeBadge = el("modeBadge");
  modeBadge.textContent = `MODE: ${data.mode}`;
  modeBadge.className = data.mode === "ACTIVE" ? "pill pill-ok" : "pill pill-warn";

  const overdueBadge = el("overdueBadge");
  overdueBadge.textContent = `OVERDUE: ${data.overdueCount}`;
  overdueBadge.className = data.overdueCount > 0 ? "pill pill-danger" : "pill pill-neutral";

  el("lastRefreshText").textContent = `Refresh: ${formatISTShort(data.now)}`;
  el("lastTickText").textContent = `Last tick: ${formatISTShort(data.lastTick)}`;
  el("totalCasesCount").textContent = String(data.totalCases);
  el("pageText").textContent = `Page ${data.page}`;

  const lastTickMs = data.lastTick ? Date.parse(data.lastTick) : 0;
  const nowMs = Date.parse(data.now);
  const stale = !data.lastTick || (nowMs - lastTickMs > 150000);
  el("staleBanner").classList.toggle("hidden", !stale);

  const incBox = el("incidentsBox");
  const incList = el("incidentsList");
  clearNode(incList);
  if (data.incidents.length > 0) {
    incBox.classList.remove("hidden");
    for (const inc of data.incidents) {
      addTextEl(incList, "li", "small", `${inc.id} · ${inc.signature} · opened ${formatISTShort(inc.opened)}`);
    }
  } else {
    incBox.classList.add("hidden");
  }

  const alertBox = el("alertsBox");
  const alertList = el("alertsList");
  clearNode(alertList);
  if (data.alerts.length > 0) {
    alertBox.classList.remove("hidden");
    for (const a of data.alerts) {
      addTextEl(alertList, "li", "small", `[${a.status}] ${a.kind} · ${a.ticket}: ${a.draft}`);
    }
  } else {
    alertBox.classList.add("hidden");
  }

  const list = el("queueList");
  clearNode(list);
  if (data.cases.length === 0) {
    addTextEl(list, "li", "muted small", "No cases yet.");
  }
  for (const item of data.cases) {
    const li = document.createElement("li");
    li.className = "queue-item";
    if (item.overdue > 0 && item.state !== "CLOSED") li.classList.add("overdue");
    if (item.ticket === selectedTicket) li.classList.add("selected");

    const top = document.createElement("div");
    top.className = "queue-top";
    addTextEl(top, "span", "", `${item.ticket} (${item.lang})`);
    addTextEl(top, "span", "", `${item.queue} · ${item.owner}`);
    li.appendChild(top);

    const sub = document.createElement("div");
    sub.className = "queue-sub";
    sub.textContent = `${item.state} · ${item.order || "no order"} · ${formatCountdown(item.due, data.now, item.overdue)}`;
    li.appendChild(sub);

    if (item.owner === "HUMAN" && item.state !== "CLOSED" && !item.manualVerified) {
      addTextEl(li, "span", "pill pill-danger", "UNVERIFIED MANUAL");
    }

    li.addEventListener("click", () => loadCasePacket(item.ticket));
    list.appendChild(li);
  }

  // Global dispatch list
  const gdList = el("globalDispatchList");
  if (gdList) {
    clearNode(gdList);
    for (const d of data.dispatch ?? []) {
      addTextEl(gdList, "li", "", `[${d.status}] ${d.id} · reason=${d.reason} · due=${formatISTShort(d.due)}`);
    }
    if ((data.dispatch ?? []).length === 0) {
      addTextEl(gdList, "li", "muted", "No dispatch jobs queued.");
    }
  }
}

function renderPacket(packet) {
  currentPacket = packet;
  selectedTicket = packet.ticket;
  el("emptyDetail").classList.add("hidden");
  el("caseDetail").classList.remove("hidden");

  el("detailTicket").textContent = `${packet.ticket} (v${packet.version})`;
  el("detailMeta").textContent = `${packet.customer} · Channel: ${packet.channel} · Source: ${packet.source} · Lang: ${packet.lang} · Order: ${packet.order || "none"} · Queue: ${packet.queue} · Owner: ${packet.owner} · State: ${packet.state} · Last inbound: ${formatISTShort(packet.lastInbound)}`;

  const badges = el("detailBadges");
  clearNode(badges);
  addTextEl(badges, "span", packet.owner === "HUMAN" ? "pill pill-warn" : "pill pill-ok", `OWNER: ${packet.owner}`);
  addTextEl(badges, "span", packet.overdue > 0 ? "pill pill-danger" : "pill pill-neutral", packet.overdue > 0 ? `OVERDUE (${packet.overdue})` : `DUE: ${formatISTShort(packet.due)}`);
  if (packet.owner === "HUMAN" && packet.state !== "CLOSED") {
    addTextEl(
      badges,
      "span",
      packet.manualVerified ? "pill pill-ok" : "pill pill-danger",
      packet.manualVerified ? `MANUAL VERIFIED (${packet.manualVerifiedRef})` : "MANUAL UNVERIFIED"
    );
  }

  el("detailIssue").textContent = packet.issue;
  el("detailNext").textContent = `Next step: ${packet.next}`;

  const reasonsEl = el("detailReasons");
  clearNode(reasonsEl);
  for (const r of packet.reasons) {
    addTextEl(reasonsEl, "span", "pill pill-neutral", r);
  }

  const evList = el("detailEvidence");
  clearNode(evList);
  for (const e of packet.evidence) addTextEl(evList, "li", "", e);

  const actList = el("detailActions");
  clearNode(actList);
  for (const a of packet.actions) addTextEl(actList, "li", "", a);

  const alertsEl = el("detailAlerts");
  clearNode(alertsEl);
  for (const al of packet.alerts) {
    addTextEl(alertsEl, "div", "pill pill-warn", `[${al.status}] ${al.kind}: ${al.draft}`);
  }

  el("detailTranscriptNote").textContent = packet.transcriptNote;

  const eventsEl = el("detailEvents");
  clearNode(eventsEl);
  for (const ev of packet.events) {
    addTextEl(eventsEl, "li", "", `#${ev.seq} [${formatISTShort(ev.at)}] ${ev.actor} (${ev.kind}): ${ev.text}`);
  }

  // Journey & Consent tab
  const j = packet.journey;
  el("journeyMeta").textContent = j
    ? `Active Journey ${j.id} · channel=${j.channel} · step=${j.step} · v${j.version} · expires ${formatISTShort(j.expires)}`
    : "No active guided journey on this ticket.";
  const permList = el("permissionList");
  clearNode(permList);
  for (const p of packet.permissions ?? []) {
    addTextEl(
      permList,
      "li",
      "",
      `${p.channel} / ${p.purpose}: ${p.granted ? "GRANTED" : "DENIED"} (expires ${formatISTShort(p.expires)})`
    );
  }
  if ((packet.permissions ?? []).length === 0) {
    addTextEl(permList, "li", "muted", "Default denied (no recorded channel permission).");
  }

  // Evidence tab
  const evItemsList = el("evidenceItemsList");
  clearNode(evItemsList);
  for (const item of packet.evidenceItems ?? []) {
    addTextEl(
      evItemsList,
      "li",
      "",
      `${item.id} · ${item.kind} (${item.origin}) · ref=${item.ref} · ${item.review} · ${formatISTShort(item.created)}`
    );
  }
  if ((packet.evidenceItems ?? []).length === 0) {
    addTextEl(evItemsList, "li", "muted", "No synthetic evidence attached yet.");
  }

  // Schedule tab
  const aptList = el("appointmentsList");
  clearNode(aptList);
  for (const a of packet.appointments ?? []) {
    const li = addTextEl(
      aptList,
      "li",
      "",
      `${a.id} · ${a.resource} · ${a.label} · ${a.state} ${a.externalRef ? "(" + a.externalRef + ")" : ""}`
    );
    if (a.state === "HELD") {
      const bookBtn = addTextEl(li, "button", "btn btn-primary btn-small", "Confirm Book");
      bookBtn.type = "button";
      bookBtn.addEventListener("click", () => runBooking("book", a.resource, 0, a.id));
    }
    if (a.state === "HELD" || a.state === "BOOKED") {
      const cancelBtn = addTextEl(li, "button", "btn btn-danger btn-small", "Cancel");
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", () => runBooking("cancel", a.resource, 0, a.id));
    }
  }
  if ((packet.appointments ?? []).length === 0) {
    addTextEl(aptList, "li", "muted", "No holds or bookings on this ticket.");
  }

  // Dispatch tab
  const tdList = el("ticketDispatchList");
  clearNode(tdList);
  for (const d of packet.dispatch ?? []) {
    addTextEl(tdList, "li", "", `[${d.status}] ${d.kind} (${d.channel}) · reason=${d.reason} · due=${formatISTShort(d.due)}`);
  }
  if ((packet.dispatch ?? []).length === 0) {
    addTextEl(tdList, "li", "muted", "No ticket-specific dispatch entries.");
  }

  if (!el("simTicket").value) {
    el("simTicket").value = packet.ticket;
  }
}

async function refreshQueue() {
  if (!deskToken) return;
  try {
    const data = await apiFetch(`/ops/queue?page=${currentPage}`);
    renderQueue(data);
    if (selectedTicket) {
      await loadCasePacket(selectedTicket, true);
    }
  } catch (err) {
    setOfflineState(true);
    setBannerError(`Queue refresh failed: ${err.code || err.message}`);
    if (err.status === 401 || err.status === 403) {
      logout();
    }
  }
}

async function loadCasePacket(ticketId, quiet = false) {
  if (!deskToken || !ticketId) return;
  try {
    const packet = await apiFetch(`/ops/cases/${ticketId}`);
    renderPacket(packet);
  } catch (err) {
    if (!quiet) setBannerError(`Could not load case ${ticketId}: ${err.code || err.message}`);
  }
}

function setCommandButtonsDisabled(disabled) {
  for (const btn of document.querySelectorAll("[data-cmd], #retryCmdBtn")) {
    btn.disabled = disabled;
  }
}

function showCmdStatus(text, isError = false) {
  const box = el("cmdStatus");
  box.textContent = text;
  box.className = isError ? "cmd-status pill-danger" : "cmd-status pill-ok";
  box.classList.remove("hidden");
}

async function sendOperatorCommand(command, reusePayload = null) {
  if (!currentPacket) {
    showCmdStatus("Select a case first.", true);
    return;
  }

  let payload = reusePayload;
  if (!payload) {
    const refVal = el("cmdRefInput").value.trim();
    const textVal = el("cmdTextInput").value.trim();
    const seqVal = Number(el("cmdSeqInput").value);
    const actorVal = el("noteActorSelect").value;

    let detail = {};
    if (command === "takeover") detail = { reason: refVal };
    else if (command === "manual_verified" || command === "restore") detail = { reference: refVal };
    else if (command === "claim") detail = {};
    else if (command === "note") detail = { actor: actorVal, text: textVal };
    else if (command === "sent") detail = { text: textVal, reference: refVal };
    else if (command === "verify") detail = { reference: refVal, outcome: textVal };
    else if (command === "close" || command === "reopen") detail = { customerEventSeq: seqVal };

    payload = {
      command,
      version: currentPacket.version,
      requestId: crypto.randomUUID(),
      detail
    };
  }

  setCommandButtonsDisabled(true);
  try {
    const updated = await apiFetch(`/ops/cases/${currentPacket.ticket}`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    pendingFailedCommand = null;
    el("retryCmdBtn").classList.add("hidden");
    showCmdStatus(`Command ${payload.command} applied (v${updated.version}).`, false);
    renderPacket(updated);
    await refreshQueue();
  } catch (err) {
    if (err.status >= 500 || !err.status) {
      pendingFailedCommand = { ticket: currentPacket.ticket, payload };
      el("retryCmdBtn").classList.remove("hidden");
    }
    showCmdStatus(`Command ${payload.command} failed (${err.code || err.message}).`, true);
  } finally {
    setCommandButtonsDisabled(false);
  }
}

async function runBooking(action, resource, starts = 0, holdId = "") {
  if (!currentPacket) return;
  try {
    const body = {
      requestId: crypto.randomUUID(),
      ticket: currentPacket.ticket,
      version: currentPacket.version,
      action,
      resource
    };
    if (starts) body.starts = starts;
    if (holdId) body.holdId = holdId;
    const res = await apiFetch("/v2/booking", { method: "POST", body: JSON.stringify(body) });
    if (action === "list") {
      const slotList = el("availableSlotsList");
      clearNode(slotList);
      for (const s of res.slots ?? []) {
        const li = addTextEl(slotList, "li", "", `${s.label} (${resource})`);
        const holdBtn = addTextEl(li, "button", "btn btn-primary btn-small", "Hold Slot");
        holdBtn.type = "button";
        holdBtn.addEventListener("click", () => runBooking("hold", resource, s.starts));
      }
    } else {
      await loadCasePacket(currentPacket.ticket);
      await refreshQueue();
    }
  } catch (err) {
    setBannerError(`Booking ${action} failed: ${err.code || err.message}`);
  }
}

function appendSimEntry(boxId, role, text, meta = "") {
  const box = el(boxId);
  const card = document.createElement("div");
  card.className = `chat-entry ${role === "customer" ? "chat-user" : "chat-bot"}`;
  addTextEl(card, "div", "", `${role === "customer" ? "Customer" : "ResolveIQ"}: ${text}`);
  if (meta) addTextEl(card, "div", "chat-meta", meta);
  box.appendChild(card);
  box.scrollTop = box.scrollHeight;
}

function startPolling() {
  stopPolling();
  refreshTimer = setInterval(() => {
    if (document.visibilityState === "visible" && deskToken) refreshQueue();
  }, 30000);
}

function stopPolling() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}

function logout() {
  deskToken = "";
  selectedTicket = "";
  currentPacket = null;
  latestQueue = null;
  pendingFailedCommand = null;
  activeFlowState = null;
  stopPolling();
  document.querySelectorAll("#deskView form").forEach(form => form.reset());
  el("flowStepForm").classList.add("hidden");
  el("flowStateBox").textContent = "";

  el("secretInput").value = "";
  el("passOutput").textContent = "";
  el("linkOutput").textContent = "";
  clearNode(el("queueList"));
  clearNode(el("incidentsList"));
  clearNode(el("alertsList"));
  clearNode(el("simTranscript"));
  clearNode(el("flowLog"));
  clearNode(el("scenarioOutput"));
  el("caseDetail").classList.add("hidden");
  el("emptyDetail").classList.remove("hidden");
  el("statusBar").classList.add("hidden");
  el("deskView").classList.add("hidden");
  el("loginView").classList.remove("hidden");
  el("staleBanner").classList.add("hidden");
  setBannerError("");
  setOfflineState(true);
}

for (const btn of document.querySelectorAll(".tab-btn")) {
  btn.addEventListener("click", () => {
    for (const b of document.querySelectorAll(".tab-btn")) b.classList.remove("active");
    for (const p of document.querySelectorAll(".tab-panel")) p.classList.add("hidden");
    btn.classList.add("active");
    el(`tab-${btn.dataset.tab}`).classList.remove("hidden");
  });
}

for (const btn of document.querySelectorAll(".sim-tab-btn")) {
  btn.addEventListener("click", () => {
    for (const b of document.querySelectorAll(".sim-tab-btn")) b.classList.remove("active");
    for (const p of document.querySelectorAll(".sim-tab-panel")) p.classList.add("hidden");
    btn.classList.add("active");
    el(`simtab-${btn.dataset.simtab}`).classList.remove("hidden");
  });
}

el("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const val = el("secretInput").value;
  if (!val) return;
  deskToken = val;
  el("secretInput").value = "";
  try {
    const queue = await apiFetch("/ops/queue?page=1");
    el("loginView").classList.add("hidden");
    el("deskView").classList.remove("hidden");
    el("statusBar").classList.remove("hidden");
    renderQueue(queue);
    startPolling();
  } catch (err) {
    deskToken = "";
    setBannerError(`Login failed: ${err.code || err.message}`);
  }
});

el("logoutBtn").addEventListener("click", logout);
el("refreshBtn").addEventListener("click", refreshQueue);

el("toggleModeBtn").addEventListener("click", async () => {
  try {
    const currentText = el("modeBadge").textContent;
    const nextMode = currentText.includes("ACTIVE") ? "PAUSED" : "ACTIVE";
    await apiFetch("/ops/mode", { method: "POST", body: JSON.stringify({ mode: nextMode }) });
    await refreshQueue();
  } catch (err) {
    setBannerError(`Mode switch failed: ${err.code || err.message}`);
  }
});

el("issuePassBtn").addEventListener("click", async () => {
  try {
    const session = deskToken;
    const customer = el("passCustomer").value;
    const res = await apiFetch("/ops/pass", { method: "POST", body: JSON.stringify({ customer }) });
    if (!session || deskToken !== session) return;
    el("simForm").reset();
    el("flowStartForm").reset();
    el("flowStepForm").reset();
    el("flowStepForm").classList.add("hidden");
    el("flowStateBox").textContent = "";
    activeFlowState = null;
    clearNode(el("simTranscript"));
    clearNode(el("flowLog"));
    el("passOutput").textContent = `Pass: ${res.pass} (expires ${formatISTShort(res.expires)})`;
    el("simPass").value = res.pass;
  } catch (err) {
    setBannerError(`Pass issue failed: ${err.code || err.message}`);
  }
});

el("prevPageBtn").addEventListener("click", () => {
  if (currentPage > 1) {
    currentPage -= 1;
    refreshQueue();
  }
});

el("nextPageBtn").addEventListener("click", () => {
  currentPage += 1;
  refreshQueue();
});

for (const btn of document.querySelectorAll("[data-cmd]")) {
  btn.addEventListener("click", () => sendOperatorCommand(btn.dataset.cmd));
}

el("retryCmdBtn").addEventListener("click", () => {
  if (pendingFailedCommand) {
    sendOperatorCommand(pendingFailedCommand.payload.command, pendingFailedCommand.payload);
  }
});

el("issueLinkBtn").addEventListener("click", async () => {
  if (!currentPacket) return;
  try {
    const res = await apiFetch("/v2/link/issue", {
      method: "POST",
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        ticket: currentPacket.ticket,
        version: currentPacket.version,
        destination: el("linkDestSelect").value
      })
    });
    el("linkOutput").textContent = `One-use ${res.destination} code: ${res.code} (expires ${formatISTShort(res.expires)})`;
    await loadCasePacket(currentPacket.ticket);
  } catch (err) {
    setBannerError(`Link issue failed: ${err.code || err.message}`);
  }
});

async function handlePermission(granted) {
  if (!currentPacket) return;
  const custCode = currentPacket.customer.replace("Tester ", "");
  if (!/^[A-E]$/.test(custCode)) {
    setBannerError("Cannot set permission for unverified customer.");
    return;
  }
  try {
    await apiFetch("/v2/permission", {
      method: "POST",
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        customer: custCode,
        channel: el("permChannel").value,
        purpose: el("permPurpose").value,
        granted
      })
    });
    await loadCasePacket(currentPacket.ticket);
    await refreshQueue();
  } catch (err) {
    setBannerError(`Permission update failed: ${err.code || err.message}`);
  }
}

el("grantPermBtn").addEventListener("click", () => handlePermission(1));
el("revokePermBtn").addEventListener("click", () => handlePermission(0));

el("attachEvBtn").addEventListener("click", async () => {
  if (!currentPacket) return;
  try {
    const updated = await apiFetch("/v2/evidence", {
      method: "POST",
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        ticket: currentPacket.ticket,
        version: currentPacket.version,
        kind: el("evKind").value,
        origin: el("evOrigin").value,
        ref: el("evRef").value.trim()
      })
    });
    renderPacket(updated);
    await refreshQueue();
  } catch (err) {
    setBannerError(`Evidence attach failed: ${err.code || err.message}`);
  }
});

el("listSlotsBtn").addEventListener("click", () => runBooking("list", el("bookResource").value));

el("simForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  let text = el("simText").value;
  let pass = el("simPass").value.trim().toUpperCase();

  const demoMatch = text.match(/\bDEMO\s+([0-9A-Fa-f]{12})\b/);
  if (demoMatch) {
    if (!pass) pass = demoMatch[1].toUpperCase();
    text = text.replace(demoMatch[0], "").trim() || "DEMO";
    el("simPass").value = pass;
  }

  const body = {
    pass,
    ticket: el("simTicket").value.trim().toUpperCase(),
    order: el("simOrder").value.trim().toUpperCase(),
    lang: el("simLang").value,
    intent: el("simIntent").value,
    text,
    evidence: el("simEvidence").value,
    fault: el("simFault").value
  };

  appendSimEntry("simTranscript", "customer", text);
  try {
    const reply = await apiFetch("/local/turn", { method: "POST", body: JSON.stringify(body) });
    if (reply.ticket) {
      el("simTicket").value = reply.ticket;
      selectedTicket = reply.ticket;
    }
    let reasonsText = "";
    if (reply.ticket) {
      const pkt = await apiFetch(`/ops/cases/${reply.ticket}`).catch(() => null);
      if (pkt) {
        reasonsText = ` · reasons=${pkt.reasons.join(",") || "none"}`;
        renderPacket(pkt);
      }
    }
    const meta = `directive=${reply.directive} · state=${reply.state} · ticket=${reply.ticket || "—"} · dup=${reply.duplicate}${reasonsText}`;
    appendSimEntry("simTranscript", "bot", reply.reply || "(SILENT)", meta);
    await refreshQueue();
  } catch (err) {
    appendSimEntry("simTranscript", "bot", `ERROR ${err.code || err.message}`, "Local simulator unavailable or rejected");
  }
});

el("simClearBtn").addEventListener("click", () => clearNode(el("simTranscript")));

el("flowStartForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pass = el("simPass").value.trim().toUpperCase();
  const body = {
    pass,
    ticket: el("simTicket").value.trim().toUpperCase(),
    order: el("flowOrder").value.trim().toUpperCase(),
    lang: el("simLang").value,
    intent: el("flowIntent").value,
    text: el("flowText").value.trim(),
    evidence: "",
    fault: "",
    channel: "whatsapp",
    requestId: crypto.randomUUID()
  };
  appendSimEntry("flowLog", "customer", body.text);
  try {
    const res = await apiFetch("/local/journey/start", { method: "POST", body: JSON.stringify(body) });
    appendSimEntry("flowLog", "bot", res.reply || "(SILENT)", `directive=${res.directive} · ticket=${res.ticket}`);
    if (res.directive === "GUIDED" && res.journeyId) {
      activeFlowState = { journeyId: res.journeyId, version: res.version, step: "resume", ticket: res.ticket };
      el("flowStepForm").classList.remove("hidden");
      el("flowStateBox").textContent = `Journey ${res.journeyId} · ${res.ticket}`;
      el("flowStepInput").value = "resume";
      el("flowVersionInput").value = String(res.version);
    }
    if (res.ticket) await loadCasePacket(res.ticket);
    await refreshQueue();
  } catch (err) {
    appendSimEntry("flowLog", "bot", `ERROR ${err.code || err.message}`);
  }
});

el("flowStepForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!activeFlowState) return;
  const val = el("flowValueInput").value;
  appendSimEntry("flowLog", "customer", `[${activeFlowState.step}] ${val}`);
  try {
    const res = await apiFetch("/local/journey/step", {
      method: "POST",
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        journeyId: activeFlowState.journeyId,
        version: activeFlowState.version,
        step: activeFlowState.step,
        value: val
      })
    });
    appendSimEntry("flowLog", "bot", res.reply || "(SILENT)", `result=${res.result} · next=${res.step} · v=${res.version}`);
    if (res.step === "exit") {
      activeFlowState = null;
      el("flowStepForm").classList.add("hidden");
    } else {
      activeFlowState.step = res.step;
      activeFlowState.version = res.version;
      el("flowStepInput").value = res.step;
      el("flowVersionInput").value = String(res.version);
      el("flowValueInput").value = "";
    }
    await loadCasePacket(res.ticket);
    await refreshQueue();
  } catch (err) {
    appendSimEntry("flowLog", "bot", `ERROR ${err.code || err.message}`);
  }
});

el("runScenarioBtn").addEventListener("click", async () => {
  const button = el("runScenarioBtn");
  const out = el("scenarioOutput");
  const token = deskToken;
  button.disabled = true;
  out.textContent = "Running isolated checks…";
  try {
    const sc = await apiFetch("/local/scenario", {method:"POST", body:JSON.stringify({id:el("scenarioSelect").value})});
    if (!deskToken || deskToken !== token) return;
    clearNode(out);
    const left = addTextEl(out,"div","sub-box","");
    addTextEl(left,"h3","",`Passed · ${sc.id} · ${sc.channel}`);
    const right = addTextEl(out,"div","sub-box","");
    addTextEl(right,"h3","","Recorded events");
    for (const rows of [sc.cases,sc.jobs,sc.bookings,sc.evidence,sc.events]) {
      for (const row of rows) addTextEl(rows===sc.events?right:left,"p","small",Object.values(row).filter(Boolean).join(" · "));
    }
  } catch (err) {
    if (deskToken === token) out.textContent = err.status===404 ? "Start npm.cmd run lab and open http://127.0.0.1:8790 for isolated scenarios." : "Scenario failed. Check the local test suite.";
  } finally {button.disabled=false;}
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && deskToken) refreshQueue();
});
