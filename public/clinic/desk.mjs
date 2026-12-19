const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const REFRESH_INTERVAL_MS = 30 * 1000;
const STORAGE_TOKEN_KEY = "sahyog_clinic_staff_token";

const state = {
  token: "",
  role: "",
  demoMode: false,
  desk: null,
  activeTab: "today",
  selectedEnquiryId: "",
  selectedDate: "",
  simSessionId: "",
  metrics: null,
  lastActivityAt: Date.now(),
  refreshTimer: null,
  idleTimer: null
};

const el = (id) => document.getElementById(id);

function node(tag, cls = "", text = "") {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null && text !== "") n.textContent = String(text);
  return n;
}

function clear(parent) {
  while (parent.firstChild) parent.removeChild(parent.firstChild);
}

function fmtIst(ms) {
  if (!ms) return "--";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  }).format(ms).replace(/am|pm/gi, (m) => m.toUpperCase()) + " IST";
}

function showToast(msg, isError = false) {
  const b = el("toastBanner");
  b.textContent = msg;
  b.className = isError ? "alert alert-error" : "alert";
  b.classList.remove("hidden");
  setTimeout(() => {
    if (b.textContent === msg) b.classList.add("hidden");
  }, 6000);
}

function bumpActivity() {
  state.lastActivityAt = Date.now();
}

function resetIdleTimer() {
  if (state.idleTimer) clearInterval(state.idleTimer);
  state.idleTimer = setInterval(() => {
    if (state.token && Date.now() - state.lastActivityAt >= IDLE_TIMEOUT_MS) {
      logout("Signed out automatically after 15 minutes of inactivity.");
    }
  }, 5000);
}

function logout(notice = "") {
  state.token = "";
  state.role = "";
  state.desk = null;
  state.selectedEnquiryId = "";
  sessionStorage.removeItem(STORAGE_TOKEN_KEY);
  state.simSessionId = "";
  for (const form of document.querySelectorAll("form")) form.reset();
  for (const id of ["issuedPassBox", "simOutput", "deskTurnOutput"]) {
    el(id).textContent = "";
    el(id).classList.add("hidden");
  }
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  el("workspace").classList.add("hidden");
  el("topbarActions").classList.add("hidden");
  el("badgeRole").classList.add("hidden");
  el("badgeClock").classList.add("hidden");
  el("tabBtnDiagnostics").classList.add("hidden");
  el("supervisorEnrollCard").classList.add("hidden");
  el("loginPanel").classList.remove("hidden");
  el("detailPane").classList.add("hidden");
  el("workspace").querySelector(".workspace-grid").classList.remove("with-detail");
  if (notice) {
    el("loginError").textContent = notice;
    el("loginError").classList.remove("hidden");
  }
}

async function api(path, { method = "GET", body = null, auth = true } = {}) {
  bumpActivity();
  const headers = {};
  if (auth && state.token) headers.Authorization = `Bearer ${state.token}`;
  if (body !== null) headers["Content-Type"] = "application/json";

  const res = await fetch(path, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({ ok: false, error: "INVALID_RESPONSE" }));
  if (res.status === 401 && auth) {
    logout("Session expired or unauthorized. Please sign in.");
    throw new Error(data.message || data.error || "Unauthorized");
  }
  if (!res.ok) {
    throw new Error(data.message || data.error || `HTTP ${res.status}`);
  }
  return data;
}

function makeReqId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

async function runCommand(payload, refreshAfter = true) {
  try {
    const res = await api("/clinic/command", {
      method: "POST",
      body: { ...payload, requestId: makeReqId(payload.action || "cmd") }
    });
    showToast(`Completed: ${payload.action}`);
    if (refreshAfter) await loadDesk();
    if (state.selectedEnquiryId) await openEnquiryDetail(state.selectedEnquiryId);
    return res;
  } catch (err) {
    showToast(err.message, true);
    return null;
  }
}

function renderKpis(desk) {
  const grid = el("summaryGrid");
  clear(grid);
  const items = [
    ["Booked Today", desk.summary.booked],
    ["Checked In", desk.summary.checkedIn],
    ["Completed", desk.summary.completed],
    ["No-Show", desk.summary.noShow],
    ["Active Holds", desk.summary.held],
    ["Human Queue", desk.summary.humanOwned],
    ["Due Follow-ups", desk.summary.dueTasks],
    ["Needs Review", desk.summary.reviewTasks]
  ];
  for (const [label, val] of items) {
    const box = node("div", "kpi-box");
    box.append(node("div", "kpi-val", val), node("div", "kpi-label", label));
    grid.append(box);
  }
}

function renderTaskRow(t, includeQuickActions = true) {
  const item = node("div", "list-item");
  const head = node("div", "row-between");
  const badgeCls = t.state === "DUE" ? "pill-safe" : t.state === "REVIEW" ? "pill-danger" : t.state === "HELD" ? "pill-warn" : "pill-muted";
  head.append(
    node("strong", "", `${t.kind} · Alias ${t.alias || "?"} (${t.milestone})`),
    node("span", `pill ${badgeCls}`, `${t.state}${t.reason ? ` · ${t.reason}` : ""}`)
  );
  item.append(head);
  item.append(node("div", "muted", `Due: ${fmtIst(t.due_at)}${t.assigned_operator ? ` · Claimed by ${t.assigned_operator}` : ""}`));
  if (t.draft) item.append(node("div", "", t.draft));

  if (includeQuickActions) {
    const actions = node("div", "row-wrap");
    if (t.enquiry_id) {
      const btnView = node("button", "btn btn-sm btn-secondary", "Open Enquiry");
      btnView.type = "button";
      btnView.addEventListener("click", () => openEnquiryDetail(t.enquiry_id));
      actions.append(btnView);
    }
    if (t.state === "DUE" || t.state === "REVIEW") {
      const btnClaim = node("button", "btn btn-sm btn-secondary", "Claim");
      btnClaim.type = "button";
      btnClaim.addEventListener("click", () => runCommand({ action: "claim", taskId: t.id }));
      actions.append(btnClaim);
    }
    if (t.state === "DUE" && ["DAY_BEFORE", "NO_SHOW_REBOOK", "REPORT_READY", "RETEST"].includes(t.kind)) {
      const btnSend = node("button", "btn btn-sm btn-primary", "Send (Simulated)");
      btnSend.type = "button";
      btnSend.addEventListener("click", () => runCommand({ action: "disposition", taskId: t.id, disposition: "SENT_SIMULATED" }));
      actions.append(btnSend);
    }
    if (t.state === "DUE" || t.state === "CLAIMED" || t.state === "REVIEW") {
      const btnDone = node("button", "btn btn-sm btn-secondary", "Mark Done");
      btnDone.type = "button";
      btnDone.addEventListener("click", () => runCommand({ action: "disposition", taskId: t.id, disposition: "DONE" }));
      actions.append(btnDone);
    }
    if (actions.childNodes.length) item.append(actions);
  }
  return item;
}

function renderVisitRow(v) {
  const item = node("div", "list-item");
  const head = node("div", "row-between");
  head.append(
    node("strong", "", `${v.id} · Alias ${v.alias || "?"} · ${v.service} (${v.resource})`),
    node("span", "pill pill-info", v.status)
  );
  item.append(head, node("div", "muted", `Slot: ${fmtIst(v.start_at)}`));

  const actions = node("div", "row-wrap");
  const btnDetail = node("button", "btn btn-sm btn-secondary", "Detail");
  btnDetail.type = "button";
  btnDetail.addEventListener("click", () => openEnquiryDetail(v.enquiry_id));
  actions.append(btnDetail);

  if (v.status === "BOOKED") {
    const btnIn = node("button", "btn btn-sm btn-primary", "Check In");
    btnIn.type = "button";
    btnIn.addEventListener("click", () => runCommand({ action: "checkIn", visitId: v.id }));
    actions.append(btnIn);

    const btnNs = node("button", "btn btn-sm btn-secondary", "Mark No-Show");
    btnNs.type = "button";
    btnNs.addEventListener("click", () => runCommand({ action: "markNoShow", visitId: v.id }));
    actions.append(btnNs);
  }
  if (v.status === "CHECKED_IN") {
    const btnDone = node("button", "btn btn-sm btn-primary", "Complete");
    btnDone.type = "button";
    btnDone.addEventListener("click", () => runCommand({ action: "complete", visitId: v.id }));
    actions.append(btnDone);
  }
  if (v.status === "HELD") {
    const btnRel = node("button", "btn btn-sm btn-secondary", "Release Hold");
    btnRel.type = "button";
    btnRel.addEventListener("click", () => runCommand({ action: "releaseHold", visitId: v.id }));
    actions.append(btnRel);
  }
  item.append(actions);
  return item;
}

function renderCalendar(desk) {
  const container = el("calScheduleContainer");
  clear(container);
  el("calDateInput").value = desk.selectedDate;

  for (const res of desk.calendar.resources) {
    const card = node("div", "card");
    card.append(node("h4", "", `${res.id} · ${res.service} (${res.duration_min}m)`));
    const list = node("div", "stack");

    const blocks = desk.calendar.blocks.filter((b) => b.resource === res.id);
    for (const blk of blocks) {
      const box = node("div", "list-item");
      box.append(node("span", "pill pill-danger", "BLOCKED"), node("div", "", `${fmtIst(blk.start_at)} – ${fmtIst(blk.end_at)} · ${blk.reason}`));
      if (state.role === "SUPERVISOR") {
        const btnUnb = node("button", "btn btn-sm btn-secondary", "Unblock");
        btnUnb.type = "button";
        btnUnb.addEventListener("click", () => runCommand({ action: "unblock", blockId: blk.id }));
        box.append(btnUnb);
      }
      list.append(box);
    }

    const visits = desk.calendar.visits.filter((v) => v.resource === res.id);
    for (const v of visits) {
      list.append(renderVisitRow(v));
    }

    const open = desk.calendar.openSlots[res.service] || [];
    const openHdr = node("div", "muted", `Open Slots (${open.length}):`);
    list.append(openHdr);
    for (const s of open.slice(0, 6)) {
      list.append(node("div", "list-item", `${s.label} (${res.service})`));
    }
    card.append(list);
    container.append(card);
  }
}

function renderDesk() {
  const desk = state.desk;
  if (!desk) return;

  el("badgeMode").textContent = `MODE: ${desk.mode}`;
  el("badgeMode").className = desk.mode === "ACTIVE" ? "pill pill-safe" : "pill pill-warn";
  el("badgeRole").textContent = `ROLE: ${state.role}`;
  el("badgeRole").classList.remove("hidden");

  if (state.role === "SUPERVISOR") {
    el("btnToggleMode").classList.remove("hidden");
    el("btnToggleMode").textContent = desk.mode === "ACTIVE" ? "Pause Mode" : "Activate Mode";
    el("supervisorBlockCard").classList.remove("hidden");
    el("tabBtnDiagnostics").classList.remove("hidden");
    el("supervisorEnrollCard").classList.remove("hidden");
  } else {
    el("btnToggleMode").classList.add("hidden");
    el("supervisorBlockCard").classList.add("hidden");
    el("tabBtnDiagnostics").classList.add("hidden");
    el("supervisorEnrollCard").classList.add("hidden");
  }

  if (desk.demoMode) {
    el("demoControls").classList.remove("hidden");
    el("badgeClock").classList.remove("hidden");
    el("badgeClock").textContent = `CLOCK: ${fmtIst(desk.now)}`;
    el("demoClockReadout").textContent = `Current simulated time: ${fmtIst(desk.now)}`;
  }

  if (!el("intakeDate").value) el("intakeDate").value = desk.todayIst;

  renderKpis(desk);

  const todayVisits = el("todayVisitsList");
  clear(todayVisits);
  if (desk.nextVisits.length === 0) todayVisits.append(node("p", "muted", "No active BOOKED or CHECKED_IN visits today."));
  for (const v of desk.nextVisits) todayVisits.append(renderVisitRow(v));

  const missed = el("missedList");
  clear(missed);
  if (desk.missedCandidates.length === 0) missed.append(node("p", "muted", "No visits pending 15-minute attendance check."));
  for (const v of desk.missedCandidates) missed.append(renderVisitRow(v));

  const todayTasks = el("todayTasksList");
  clear(todayTasks);
  if (desk.overdueTasks.length === 0) todayTasks.append(node("p", "muted", "No due or review tasks."));
  for (const t of desk.overdueTasks) todayTasks.append(renderTaskRow(t, true));

  const allTasks = el("tasksFullList");
  clear(allTasks);
  if (desk.tasks.length === 0) allTasks.append(node("p", "muted", "No tasks recorded yet."));
  for (const t of desk.tasks) allTasks.append(renderTaskRow(t, true));

  const permList = el("permissionsSummary");
  clear(permList);
  for (const p of desk.permissions) {
    const row = node("div", "list-item", `Alias ${p.alias} · ${p.channel} · ${p.purpose} -> ${p.granted === 1 && !p.revoked_at ? "GRANTED" : "REVOKED"} (via ${p.source})`);
    permList.append(row);
  }

  const recList = el("recallsList");
  clear(recList);
  for (const r of desk.recalls) {
    const box = node("div", "list-item");
    box.append(node("div", "", `${r.id} · Due ${r.due_date} · Ref ${r.approval_ref}${r.linked_enquiry_id ? ` -> Linked ${r.linked_enquiry_id}` : ""}`));
    if (state.role === "SUPERVISOR" && !r.revoked_at) {
      const btnRev = node("button", "btn btn-sm btn-danger", "Revoke Recall");
      btnRev.type = "button";
      btnRev.addEventListener("click", () => runCommand({ action: "revokeRecall", recallId: r.id, reason: "Supervisor revoked" }));
      box.append(btnRev);
    }
    recList.append(box);
  }

  renderCalendar(desk);

  const humanList = el("humanQueueList");
  clear(humanList);
  if (desk.humanQueue.length === 0) humanList.append(node("p", "muted", "No active human-owned enquiries."));
  for (const e of desk.humanQueue) {
    const item = node("div", "list-item");
    item.append(node("strong", "", `${e.id} · Alias ${e.alias || "ANON"} · ${e.service} · ${e.status}`));
    const btnOpen = node("button", "btn btn-sm btn-primary", "Open & Review");
    btnOpen.type = "button";
    btnOpen.addEventListener("click", () => openEnquiryDetail(e.id));
    item.append(btnOpen);
    humanList.append(item);
  }

  const allEnq = el("allEnquiriesList");
  clear(allEnq);
  for (const e of desk.enquiries) {
    const item = node("div", "list-item");
    item.append(
      node("div", "row-between", `${e.id} · Alias ${e.alias || "ANON"} · ${e.service} · ${e.status} (Owner: ${e.owner})`),
      node("div", "muted", e.latest_visit_id ? `Latest Visit: ${e.latest_visit_id} (${e.latest_visit_status})` : "No visit yet")
    );
    const btnOpen = node("button", "btn btn-sm btn-secondary", "Inspect");
    btnOpen.type = "button";
    btnOpen.addEventListener("click", () => openEnquiryDetail(e.id));
    item.append(btnOpen);
    allEnq.append(item);
  }

  renderPeopleAndHistory(desk);
  renderWorkItems(desk);
}

function renderPeopleAndHistory(desk) {
  const peopleBox = el("peopleList");
  const histBox = el("historyTurnsList");
  clear(peopleBox);
  clear(histBox);

  const q = (el("peopleSearch")?.value || "").trim().toLowerCase();
  const profiles = (desk.profiles || []).filter((p) => {
    if (!q) return true;
    const matchMain = [p.display_alias, p.alias, p.thread_enquiry_id, p.thread_visit_id]
      .some((f) => String(f || "").toLowerCase().includes(q));
    if (matchMain) return true;
    return (desk.enquiries || []).some((e) => e.alias === p.alias && (e.id.toLowerCase().includes(q) || String(e.latest_visit_id || "").toLowerCase().includes(q)));
  });

  if (profiles.length === 0) {
    peopleBox.append(node("p", "muted", "No matching profiles."));
  }
  for (const p of profiles) {
    const card = node("div", "list-item");
    const statusFlags = [];
    if (p.locked === 1) statusFlags.push("LOCKED");
    if (p.muted === 1) statusFlags.push("MUTED");
    if (p.memory_consent === 1) statusFlags.push("MEMORY ON");
    const head = node("div", "row-between");
    head.append(
      node("strong", "", `${p.display_alias} · ${p.alias} (${p.lang}${p.period ? ` / ${p.period}` : ""})`),
      node("span", `pill ${p.locked === 1 ? "pill-danger" : "pill-info"}`, statusFlags.join(" · ") || "STANDARD")
    );
    card.append(head);
    const activeV = (desk.enquiries || []).find((e) => e.alias === p.alias && e.latest_visit_id);
    const workCount = (desk.workItems || []).filter((w) => w.profile_id === p.id && ["OPEN", "IN_PROGRESS", "REOPENED"].includes(w.state)).length;
    card.append(
      node(
        "div",
        "muted",
        `${activeV ? `Latest Visit: ${activeV.latest_visit_id} (${activeV.latest_visit_status})` : "No active visit"} · Open Work: ${workCount}${p.thread_pending_question ? ` · Pending: ${p.thread_pending_question}` : ""}`
      )
    );
    const row = node("div", "row-wrap");
    const btnPass = node("button", "btn btn-sm btn-secondary", "Issue 30m Pass");
    btnPass.type = "button";
    btnPass.addEventListener("click", async () => {
      try {
        const res = await api("/clinic/session", {
          method: "POST",
          body: { requestId: makeReqId("sess"), alias: p.alias, preferredLang: p.lang }
        });
        state.simSessionId = res.sessionId;
        el("simSession").value = res.sessionId;
        el("issuedPassBox").textContent = `Token for ${p.display_alias} (${res.alias}): ${res.commandToken}`;
        el("issuedPassBox").classList.remove("hidden");
        showToast(`Issued 30m pass for ${p.display_alias}`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    row.append(btnPass);

    if (p.thread_enquiry_id) {
      const btnDet = node("button", "btn btn-sm btn-secondary", "Open Focus Enquiry");
      btnDet.type = "button";
      btnDet.addEventListener("click", () => openEnquiryDetail(p.thread_enquiry_id));
      row.append(btnDet);
    }

    if (state.role === "SUPERVISOR" && (p.locked === 1 || p.muted === 1)) {
      const btnUnl = node("button", "btn btn-sm btn-primary", "Resolve Identity Review");
      btnUnl.type = "button";
      btnUnl.addEventListener("click", () => runCommand({ action: "resolveIdentityReview", profileId: p.id, unlock: true, unmute: true }));
      row.append(btnUnl);
    }
    card.append(row);
    peopleBox.append(card);
  }

  const turns = desk.recentTurns || [];
  if (turns.length === 0) {
    histBox.append(node("p", "muted", "No consented conversation history recorded yet."));
  }
  for (const t of turns.slice(0, 40)) {
    histBox.append(
      node(
        "div",
        "list-item",
        `${fmtIst(t.event_time)} · ${t.display_alias} [${t.role}] (${t.action || t.intent}): ${t.safe_summary}`
      )
    );
  }
}

function renderWorkItems(desk) {
  const container = el("workItemsList");
  clear(container);

  const catFilter = el("workFilterCategory")?.value || "";
  const statFilter = el("workFilterStatus")?.value || "";
  const assFilter = (el("workFilterAssignee")?.value || "").trim().toLowerCase();
  const overdueOnly = Boolean(el("workFilterOverdue")?.checked);

  const filtered = (desk.workItems || []).filter((w) => {
    if (catFilter && w.category !== catFilter) return false;
    if (statFilter && w.state !== statFilter) return false;
    if (assFilter && !String(w.assignee || "").toLowerCase().includes(assFilter)) return false;
    if (overdueOnly && !(["OPEN", "IN_PROGRESS", "REOPENED"].includes(w.state) && w.due_at <= desk.now)) return false;
    return true;
  });

  if (filtered.length === 0) {
    container.append(node("p", "muted", "No matching staff requests."));
    return;
  }

  const outcomeOptions = [
    "RESOLVED_INBOX",
    "RESOLVED_CALL",
    "ASSISTED_AT_DESK",
    "DUPLICATE",
    "NO_ACTION_NEEDED",
    "ESCALATED_SUPERVISOR"
  ];

  for (const w of filtered) {
    const isUrgent = w.category === "URGENT_REVIEW" && w.state !== "DONE";
    const card = node("div", isUrgent ? "list-item urgent-banner" : "list-item");
    const head = node("div", "row-between");
    head.append(
      node("strong", "", `${w.id} · ${w.category} (v${w.version})`),
      node("span", `pill ${w.state === "DONE" ? "pill-safe" : isUrgent ? "pill-danger" : "pill-warn"}`, w.state)
    );
    card.append(head);
    card.append(
      node(
        "div",
        "",
        `${w.safe_note} · Person: ${w.display_alias || w.profile_alias || "Anonymous"} · Due: ${fmtIst(w.due_at)}${w.assignee ? ` · Assignee: ${w.assignee}` : ""}${w.outcome ? ` · Outcome: ${w.outcome}` : ""}`
      )
    );

    const actions = node("div", "row-wrap");
    if (w.state === "OPEN" || w.state === "REOPENED") {
      const btnStart = node("button", "btn btn-sm btn-secondary", "Start Work");
      btnStart.type = "button";
      btnStart.addEventListener("click", () => runCommand({ action: "workStart", workId: w.id, expectedVersion: w.version }));
      actions.append(btnStart);
    }
    if (w.state === "OPEN" || w.state === "IN_PROGRESS" || w.state === "REOPENED") {
      const selOut = node("select", "sel-auto");
      for (const o of outcomeOptions) {
        const opt = document.createElement("option");
        opt.value = o;
        opt.textContent = o;
        selOut.append(opt);
      }
      const btnComp = node("button", "btn btn-sm btn-primary", "Complete Work");
      btnComp.type = "button";
      btnComp.addEventListener("click", () =>
        runCommand({ action: "workComplete", workId: w.id, expectedVersion: w.version, outcome: selOut.value })
      );
      actions.append(selOut, btnComp);
    }
    if (w.state === "DONE" && state.role === "SUPERVISOR") {
      const btnReop = node("button", "btn btn-sm btn-danger", "Reopen");
      btnReop.type = "button";
      btnReop.addEventListener("click", () => runCommand({ action: "workReopen", workId: w.id, expectedVersion: w.version }));
      actions.append(btnReop);
    }
    if (w.enquiry_id) {
      const btnEnq = node("button", "btn btn-sm btn-secondary", "Open Enquiry");
      btnEnq.type = "button";
      btnEnq.addEventListener("click", () => openEnquiryDetail(w.enquiry_id));
      actions.append(btnEnq);
    }
    if (actions.childNodes.length) card.append(actions);
    container.append(card);
  }
}

async function loadDiagnostics() {
  if (state.role !== "SUPERVISOR") return;
  try {
    const m = await api("/clinic/metrics?windowMinutes=15");
    state.metrics = m;
    el("metricsStaleBanner").classList.toggle("hidden", !m.staleAfter5m);

    const sumBox = el("metricsSummaryBox");
    clear(sumBox);
    sumBox.append(
      node("div", "list-item", `Window: ${m.windowMinutes}m | Turns: ${m.counts.turns} | Rejects: ${m.counts.rejects} | Confirmed Writes: ${m.counts.writesConfirmed} | Overdue Work: ${m.overdueWork} | Output Blocks: ${m.counts.outputBlocks}`),
      node("div", "list-item", `Worker p95 Latency Bucket: ${m.workerLatency.p95Bucket} | Cache Hit Rate: ${m.ratios.cacheHitRate} | Retrieval Match Rate: ${m.ratios.retrievalMatchRate} | 5xx Rate: ${m.ratios.error5xxRate} | Last Tick: ${fmtIst(m.lastTick)}`)
    );

    const trBox = el("metricsTracesList");
    clear(trBox);
    if (!m.recentFailures || m.recentFailures.length === 0) {
      trBox.append(node("p", "muted", "No recorded failure traces in the last 24h."));
    }
    for (const f of m.recentFailures || []) {
      trBox.append(node("div", "list-item", `${fmtIst(f.at)} · traceId=${f.trace_id} · stage=${f.stage} · reason=${f.reason} · latency=${f.latency_bucket}`));
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

async function openEnquiryDetail(enquiryId) {
  try {
    const data = await api(`/clinic/enquiries/${encodeURIComponent(enquiryId)}`);
    state.selectedEnquiryId = enquiryId;
    el("detailPane").classList.remove("hidden");
    el("workspace").querySelector(".workspace-grid").classList.add("with-detail");
    el("detailTitle").textContent = `${data.enquiry.id} (${data.enquiry.status})`;

    const box = el("detailContent");
    clear(box);

    const e = data.enquiry;
    box.append(
      node("div", "list-item", `Alias: ${e.alias || "ANON"} | Service: ${e.service} | Owner: ${e.owner} | Manual Verified: ${e.manual_verified_at ? fmtIst(e.manual_verified_at) : "No"}`)
    );

    const ctrl = node("div", "row-wrap");
    const addActBtn = (label, cls, fn) => {
      const b = node("button", `btn btn-sm ${cls}`, label);
      b.type = "button";
      b.addEventListener("click", fn);
      ctrl.append(b);
    };
    addActBtn("Verify Manual", "btn-primary", () => runCommand({ action: "verifyManual", enquiryId: e.id }));
    addActBtn("Take Over Conversation", "btn-danger", () => runCommand({ action: "takeover", enquiryId: e.id, reason: "Staff takeover from desk" }));
    addActBtn("Claim Human", "btn-secondary", () => runCommand({ action: "claim", enquiryId: e.id }));
    addActBtn("Resolve Complete", "btn-secondary", () => runCommand({ action: "resolve", enquiryId: e.id, returnToAi: false }));
    addActBtn("Return to AI", "btn-secondary", () => runCommand({ action: "resolve", enquiryId: e.id, returnToAi: true }));
    addActBtn("Withdraw", "btn-danger", () => runCommand({ action: "withdraw", enquiryId: e.id, reason: "Staff withdrew" }));
    box.append(ctrl);

    box.append(node("h4", "", "Visits"));
    for (const v of data.visits) {
      const vCard = renderVisitRow(v);
      if (v.status === "COMPLETED" && e.service === "TEST") {
        const repRow = node("div", "row-wrap");
        const btnRep = node("button", "btn btn-sm btn-primary", "Verify Report");
        btnRep.type = "button";
        btnRep.addEventListener("click", () => runCommand({ action: "verifyReport", visitId: v.id, verifiedRef: `LAB-${v.id.slice(-6)}` }));
        const btnRec = node("button", "btn btn-sm btn-secondary", "Approve Recall (+7d)");
        btnRec.type = "button";
        btnRec.addEventListener("click", () => {
          const d = new Date((state.desk?.now || Date.now()) + 7 * 86400000 + 330 * 60000);
          const dueDate = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
          runCommand({ action: "approveRecall", visitId: v.id, approvalRef: `DR-${v.id.slice(-5)}`, dueDate });
        });
        repRow.append(btnRep, btnRec);
        vCard.append(repRow);
      }
      if (state.role === "SUPERVISOR") {
        const supRow = node("div", "row-wrap");
        if (v.status === "NO_SHOW") {
          const btnCorr = node("button", "btn btn-sm btn-secondary", "Correct Attendance -> CHECKED_IN");
          btnCorr.type = "button";
          btnCorr.addEventListener("click", () => runCommand({ action: "correctAttendance", visitId: v.id, newStatus: "CHECKED_IN", reason: "Register verified" }));
          supRow.append(btnCorr);
        }
        const hasRep = data.results.some((r) => r.visit_id === v.id && !r.withdrawn_at);
        if (hasRep) {
          const btnWdRep = node("button", "btn btn-sm btn-danger", "Withdraw Report");
          btnWdRep.type = "button";
          btnWdRep.addEventListener("click", () => runCommand({ action: "withdrawReport", visitId: v.id, reason: "Supervisor correction" }));
          supRow.append(btnWdRep);
        }
        if (supRow.childNodes.length) vCard.append(supRow);
      }
      box.append(vCard);
    }

    box.append(node("h4", "", "Audit History"));
    for (const a of data.audit.slice(0, 10)) {
      box.append(node("div", "list-item", `${fmtIst(a.at)} · ${a.actor} · ${a.event} (${a.old_state || "-"} -> ${a.new_state || "-"})`));
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadDesk() {
  const qs = state.selectedDate ? `?date=${encodeURIComponent(state.selectedDate)}` : "";
  const data = await api(`/clinic/desk${qs}`);
  state.desk = data;
  state.role = data.role;
  renderDesk();
}

function switchTab(tabName) {
  state.activeTab = tabName;
  for (const btn of document.querySelectorAll(".tab")) {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  }
  for (const p of document.querySelectorAll(".tab-panel")) {
    p.classList.toggle("hidden", p.id !== `tab-${tabName}`);
  }
}

async function enterSignedInWorkspace() {
  el("loginError").classList.add("hidden");
  el("loginPanel").classList.add("hidden");
  el("workspace").classList.remove("hidden");
  el("topbarActions").classList.remove("hidden");
  await loadDesk();
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(() => {
    if (state.token) loadDesk().catch(() => {});
  }, REFRESH_INTERVAL_MS);
  resetIdleTimer();
}

async function init() {
  sessionStorage.removeItem(STORAGE_TOKEN_KEY);
  try {
    const health = await api("/health", { auth: false });
    state.demoMode = Boolean(health.demoMode);
    if (health.mode) {
      el("badgeMode").textContent = `MODE: ${health.mode}`;
    }
    if (state.demoMode) {
      el("demoAuthBox").classList.remove("hidden");
      el("simForm").classList.remove("hidden");
    }
  } catch {
    // Wait for user login
  }

  el("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = el("tokenInput").value.trim();
    if (!token) return;
    state.token = token;
    try {
      await enterSignedInWorkspace();
      el("tokenInput").value = "";
    } catch (err) {
      el("loginError").textContent = err.message;
      el("loginError").classList.remove("hidden");
    }
  });

  const handleDemoLogin = async (role) => {
    try {
      const data = await api("/clinic/demo/login", { method: "POST", body: { role }, auth: false });
      state.token = data.token;
      await enterSignedInWorkspace();
    } catch (err) {
      el("loginError").textContent = err.message;
      el("loginError").classList.remove("hidden");
    }
  };
  el("btnDemoReception").addEventListener("click", () => handleDemoLogin("RECEPTION"));
  el("btnDemoSupervisor").addEventListener("click", () => handleDemoLogin("SUPERVISOR"));

  el("btnLogout").addEventListener("click", () => logout("Signed out."));
  el("btnRefresh").addEventListener("click", () => loadDesk().catch((err) => showToast(err.message, true)));
  el("btnToggleMode").addEventListener("click", async () => {
    const next = state.desk?.mode === "ACTIVE" ? "PAUSED" : "ACTIVE";
    await runCommand({ action: "setMode", mode: next });
  });

  for (const t of document.querySelectorAll(".tab")) {
    t.addEventListener("click", () => switchTab(t.dataset.tab));
  }

  el("btnCloseDetail").addEventListener("click", () => {
    state.selectedEnquiryId = "";
    el("detailPane").classList.add("hidden");
    el("workspace").querySelector(".workspace-grid").classList.remove("with-detail");
  });

  el("deskIntakeForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await api("/clinic/desk/turn", {
        method: "POST",
        body: {
          requestId: makeReqId("desk"),
          alias: el("intakeAlias").value,
          service: el("intakeService").value,
          lang: el("intakeLang").value,
          preferredPeriod: el("intakePeriod").value,
          preferredDate: el("intakeDate").value,
          requestCode: el("intakeRef").value.trim(),
          text: el("intakeText").value.trim()
        }
      });
      const out = el("deskTurnOutput");
      out.textContent = res.reply || JSON.stringify(res);
      out.classList.remove("hidden");
      await loadDesk();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el("issuePassForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await api("/clinic/session", {
        method: "POST",
        body: {
          requestId: makeReqId("sess"),
          alias: el("passAlias").value,
          preferredLang: el("passLang").value
        }
      });
      state.simSessionId = res.sessionId;
      el("simSession").value = res.sessionId;
      const box = el("issuedPassBox");
      box.textContent = `Token for Alias ${res.alias}: ${res.commandToken} (valid for 30 minutes)`;
      box.classList.remove("hidden");
      el("simLang").value = res.preferredLang || "en";
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el("simForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await api("/clinic/sim/turn", {
        method: "POST",
        body: {
          requestId: makeReqId("sim"),
          sessionId: el("simSession").value.trim(),
          lang: el("simLang").value,
          text: el("simText").value.trim()
        }
      });
      const out = el("simOutput");
      out.textContent = res.reply || JSON.stringify(res);
      out.classList.remove("hidden");
      el("simText").value = "";
      await loadDesk();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el("btnLoadCal").addEventListener("click", () => {
    state.selectedDate = el("calDateInput").value;
    loadDesk().catch((err) => showToast(err.message, true));
  });

  el("blockForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const dStr = el("calDateInput").value || state.desk?.selectedDate || state.desk?.todayIst;
    const sHm = el("blockStartHm").value.split(":").map(Number);
    const eHm = el("blockEndHm").value.split(":").map(Number);
    const [y, m, d] = dStr.split("-").map(Number);
    const offset = 330 * 60000;
    const startAt = Date.UTC(y, m - 1, d, sHm[0], sHm[1], 0, 0) - offset;
    const endAt = Date.UTC(y, m - 1, d, eHm[0], eHm[1], 0, 0) - offset;
    await runCommand({
      action: "block",
      resource: el("blockResource").value,
      startAt,
      endAt,
      reason: el("blockReason").value.trim()
    });
  });

  for (const btn of document.querySelectorAll("[data-advance]")) {
    btn.addEventListener("click", async () => {
      try {
        await api("/clinic/demo/clock", {
          method: "POST",
          body: { advanceMinutes: Number(btn.dataset.advance) }
        });
        await loadDesk();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }

  el("btnDemoReset").addEventListener("click", async () => {
    try {
      await api("/clinic/demo/reset", { method: "POST", body: {} });
      state.simSessionId = "";
      el("simSession").value = "";
      showToast("Demo database reset.");
      await loadDesk();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  if (el("peopleSearch")) {
    el("peopleSearch").addEventListener("input", () => state.desk && renderPeopleAndHistory(state.desk));
  }
  for (const fid of ["workFilterCategory", "workFilterStatus", "workFilterAssignee", "workFilterOverdue"]) {
    el(fid)?.addEventListener("input", () => state.desk && renderWorkItems(state.desk));
    el(fid)?.addEventListener("change", () => state.desk && renderWorkItems(state.desk));
  }
  el("btnRefreshMetrics")?.addEventListener("click", () => loadDiagnostics());
  el("tabBtnDiagnostics")?.addEventListener("click", () => loadDiagnostics());
  el("enrollForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const phone = el("enrollPhone").value.trim();
      const displayAlias = el("enrollName").value.trim();
      const preferredLang = el("enrollLang").value;
      const res = await api("/clinic/enroll", {
        method: "POST",
        body: { requestId: makeReqId("enroll"), phone, displayAlias, preferredLang }
      });
      el("enrollPhone").value = "";
      el("enrollOutput").textContent = `Enrolled ${res.displayAlias} -> alias ${res.alias} (phone discarded server-side after HMAC).`;
      el("enrollOutput").classList.remove("hidden");
      await loadDesk();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  ["click", "keydown"].forEach((ev) => document.addEventListener(ev, bumpActivity));

  if (state.token) {
    enterSignedInWorkspace().catch(() => {});
  }
}

init();
