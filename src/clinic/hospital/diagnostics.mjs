import { sha256HexAsync } from "../identity.mjs";
import { ClinicError } from "../store.mjs";
import { buildWatermarkedPdf, newHandle, requireRole, writeHospitalAudit } from "./utils.mjs";

const SPECIMEN_ORDER = { COLLECTED: 1, IN_TRANSIT: 2, RECEIVED: 3, REJECTED: 3, REDRAW_ORDERED: 4 };

export function createDiagnosticOrder(sql, { subjectPersonId, orderType = "LAB", testCode = "CBC_DEMO", orderedBy = "DR-MEERA", addonPaise = 0, trendNote = "", recallDate = null, now = Date.now() }) {
  const id = newHandle("ORD", 6);
  const acc = newHandle("ACC", 6);
  sql.exec(
    `INSERT INTO order_record (
       id, accession_id, subject_person_id, ordered_by, order_type, test_code, status,
       prep_sheet_id, critical_flag, prep_issue, trend_note, recall_date, addon_approved, addon_paise, created_at, version
     ) VALUES (?, ?, ?, ?, ?, ?, 'ORDERED', 'LAB_FASTING_STD', 0, NULL, ?, ?, 0, ?, ?, 1)`,
    id, acc, subjectPersonId, orderedBy, String(orderType).toUpperCase(), String(testCode).toUpperCase(),
    trendNote || null, recallDate || null, Number(addonPaise) || 0, now
  );
  return { ok: true, simulated: true, orderId: id, accessionId: acc, status: "ORDERED" };
}

/**
 * H047: Home-sample collection scheduling and synthetic collector stage progression.
 */
export function manageHomeSample(sql, { action, orderId, subjectPersonId = "", zone = "DEMO-ZONE-A", windowLabel = "08:00-10:00", stage = "EN_ROUTE", now = Date.now() }) {
  if (action === "schedule") {
    const id = newHandle("HS", 6);
    sql.exec("INSERT INTO h_home_sample (id, order_id, subject_person_id, zone, window_label, collector_stage, updated_at) VALUES (?, ?, ?, ?, ?, 'ASSIGNED', ?)", id, orderId, subjectPersonId, zone, windowLabel, now);
    return { ok: true, simulated: true, homeSampleId: id, collectorStage: "ASSIGNED" };
  }
  if (!["ASSIGNED", "EN_ROUTE", "ARRIVED", "COLLECTED"].includes(stage)) throw new ClinicError(400, "INVALID_STAGE", "Invalid collector stage");
  sql.exec("UPDATE h_home_sample SET collector_stage = ?, updated_at = ? WHERE order_id = ?", stage, now, orderId);
  return { ok: true, simulated: true, orderId, collectorStage: stage };
}

/**
 * H048 & H055: Monotonic specimen tracking & sample-rejection redraw coordination.
 */
export function appendSpecimenEvent(sql, { orderId, stage, note = "", now = Date.now() }) {
  const s = String(stage || "").toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(SPECIMEN_ORDER, s)) throw new ClinicError(400, "INVALID_SPECIMEN_STAGE", "Unsupported specimen event");
  const ord = sql.exec("SELECT * FROM order_record WHERE id = ?", orderId).toArray()[0] ?? null;
  if (!ord) throw new ClinicError(404, "ORDER_NOT_FOUND", "Order not found");
  const last = sql.exec("SELECT stage FROM specimen_event WHERE order_id = ? ORDER BY at DESC, rowid DESC LIMIT 1", orderId).toArray()[0] ?? null;
  if (last && SPECIMEN_ORDER[s] < SPECIMEN_ORDER[last.stage]) {
    throw new ClinicError(409, "OUT_OF_ORDER_SPECIMEN", `Cannot transition ${last.stage} -> ${s}`);
  }
  const evId = newHandle("SPE", 6);
  sql.exec("INSERT INTO specimen_event (id, order_id, stage, note, at) VALUES (?, ?, ?, ?, ?)", evId, orderId, s, String(note).slice(0, 120), now);

  let redrawOrderId = null;
  if (s === "REJECTED") {
    const rd = createDiagnosticOrder(sql, { subjectPersonId: ord.subject_person_id, orderType: ord.order_type, testCode: `${ord.test_code}_REDRAW`, orderedBy: ord.ordered_by, now });
    redrawOrderId = rd.orderId;
    sql.exec("UPDATE order_record SET status = 'REJECTED_REDRAW_QUEUED', version = version + 1 WHERE id = ?", orderId);
  } else {
    sql.exec("UPDATE order_record SET status = ?, version = version + 1 WHERE id = ?", s, orderId);
  }
  return { ok: true, simulated: true, eventId: evId, stage: s, redrawOrderId };
}

/**
 * H049 & H050: Verified report release + auth-gated 5-minute single-use PDF download grant.
 */
export async function releaseReportAndGrant(sql, { orderId, actorRole = "CLINICIAN", now = Date.now() }) {
  requireRole(actorRole, ["CLINICIAN", "SUPERVISOR"]);
  const ord = sql.exec("SELECT * FROM order_record WHERE id = ?", orderId).toArray()[0] ?? null;
  if (!ord) throw new ClinicError(404, "ORDER_NOT_FOUND", "Order not found");

  const docId = newHandle("DOC", 6);
  sql.exec(
    "INSERT INTO h_doc_store (id, subject_person_id, doc_type, title, content_json, created_at) VALUES (?, ?, 'DIAGNOSTIC_REPORT', ?, ?, ?)",
    docId, ord.subject_person_id, `Demo Report ${ord.accession_id}`,
    JSON.stringify({ lines: [`Accession: ${ord.accession_id}`, `Test: ${ord.test_code}`, "Status: Verified by mock clinician (no real values)"] }),
    now
  );
  const relId = newHandle("REL", 6);
  sql.exec("INSERT OR REPLACE INTO report_release (id, order_id, doc_id, released_by, released_at, withdrawn_at) VALUES (?, ?, ?, ?, ?, NULL)", relId, ord.id, docId, actorRole, now);
  sql.exec("UPDATE order_record SET status = 'REPORT_READY', version = version + 1 WHERE id = ?", ord.id);

  // Create expiring 5-minute single-use grant token (never placed in URL query strings)
  const rawGrant = newHandle("GRT", 12);
  const digest = await sha256HexAsync(rawGrant);
  sql.exec(
    "INSERT INTO document_grant (id, doc_id, subject_person_id, grant_digest, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)",
    newHandle("DG", 6), docId, ord.subject_person_id, digest, now + 5 * 60000, now
  );
  return { ok: true, simulated: true, releaseId: relId, docId, grantToken: rawGrant, expiresAt: now + 5 * 60000, genericNotice: "An update is available. Contact reception or use the authenticated portal." };
}

export async function downloadGrantedDocument(sql, { grantToken, subjectPersonId, actorRole = "PATIENT", now = Date.now() }) {
  const digest = await sha256HexAsync(String(grantToken || ""));
  const g = sql.exec("SELECT * FROM document_grant WHERE grant_digest = ?", digest).toArray()[0] ?? null;
  if (!g) throw new ClinicError(404, "GRANT_NOT_FOUND", "Document grant invalid");
  if (g.subject_person_id !== subjectPersonId) {
    writeHospitalAudit(sql, { actorRole, subjectId: subjectPersonId, scope: "DOC_DOWNLOAD", purpose: "READ", outcome: "DENIED_WRONG_SUBJECT", ref: g.doc_id, now });
    throw new ClinicError(403, "WRONG_SUBJECT", "Grant does not belong to active subject");
  }
  if (g.expires_at <= now) throw new ClinicError(400, "GRANT_EXPIRED", "Document grant expired");
  if (g.used_at !== null) throw new ClinicError(409, "GRANT_REUSED", "Document grant already redeemed");

  const doc = sql.exec("SELECT * FROM h_doc_store WHERE id = ?", g.doc_id).toArray()[0] ?? null;
  if (!doc) throw new ClinicError(404, "DOC_NOT_FOUND", "Document missing");
  sql.exec("UPDATE document_grant SET used_at = ? WHERE id = ?", now, g.id);
  writeHospitalAudit(sql, { actorRole, subjectId: subjectPersonId, scope: "DOC_DOWNLOAD", purpose: "READ", outcome: "OK", ref: doc.id, now });

  const content = JSON.parse(doc.content_json || "{}");
  return {
    ok: true,
    simulated: true,
    docId: doc.id,
    contentType: "application/pdf",
    pdf: buildWatermarkedPdf({ title: doc.title, lines: content.lines || [] })
  };
}

/**
 * H051: Critical/panic-value parallel alerts to ordering doctor + nurse.
 */
export function raiseCriticalValueAlert(sql, { orderId, actorRole = "CLINICIAN", now = Date.now() }) {
  requireRole(actorRole, ["CLINICIAN", "SUPERVISOR"]);
  const ord = sql.exec("SELECT * FROM order_record WHERE id = ?", orderId).toArray()[0] ?? null;
  if (!ord) throw new ClinicError(404, "ORDER_NOT_FOUND", "Order not found");
  sql.exec("UPDATE order_record SET critical_flag = 1, version = version + 1 WHERE id = ?", ord.id);
  const docEsc = newHandle("ESC", 6);
  const nurEsc = newHandle("ESC", 6);
  sql.exec("INSERT OR IGNORE INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'CLINICAL', 'CRITICAL_VALUE_DOCTOR', ?, 'Staff-set critical value alert', 1, 'OPEN', ?, ?)", docEsc, ord.id, now + 5 * 60000, now);
  sql.exec("INSERT OR IGNORE INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'NURSING', 'CRITICAL_VALUE_NURSE', ?, 'Staff-set critical value alert', 1, 'OPEN', ?, ?)", nurEsc, ord.id, now + 5 * 60000, now);
  return { ok: true, simulated: true, orderId: ord.id, doctorAlertId: docEsc, nurseAlertId: nurEsc, calculatedAdvice: false };
}

/**
 * H052, H053, H054, H056, H057, H058, H059
 */
export function getTrendNoteOrPacs(sql, { orderId, subjectPersonId, kind = "TREND", now = Date.now() }) {
  const ord = sql.exec("SELECT * FROM order_record WHERE id = ?", orderId).toArray()[0] ?? null;
  if (!ord) throw new ClinicError(404, "ORDER_NOT_FOUND", "Order not found");
  if (ord.subject_person_id !== subjectPersonId) throw new ClinicError(403, "FOREIGN_STUDY_DENIED", "Study belongs to another subject");
  if (kind === "PACS") {
    if (ord.order_type !== "IMAGING") throw new ClinicError(400, "NOT_IMAGING", "Viewer requires imaging order");
    return { ok: true, simulated: true, viewerHandle: `PACS-FIX-${ord.accession_id}`, expiresAt: now + 5 * 60000 };
  }
  return { ok: true, simulated: true, trendNote: ord.trend_note || "No clinician-authored trend note on file", recallDate: ord.recall_date, calculatedAdvice: false };
}

export function markPrepIssue(sql, { orderId, reason = "Missed fasting check", actorRole = "RECEPTION" }) {
  requireRole(actorRole, ["RECEPTION", "CLINICIAN", "SUPERVISOR"]);
  sql.exec("UPDATE order_record SET prep_issue = ?, status = 'RESCHEDULE_NEEDED', version = version + 1 WHERE id = ?", String(reason).slice(0, 100), orderId);
  return { ok: true, simulated: true, orderId, offerReschedule: true, independentFastingAdvice: false };
}

export function approveAddonTest(sql, { orderId, approved = false, actorRole = "PATIENT" }) {
  const ord = sql.exec("SELECT * FROM order_record WHERE id = ?", orderId).toArray()[0] ?? null;
  if (!ord) throw new ClinicError(404, "ORDER_NOT_FOUND", "Order not found");
  if (!approved) return { ok: true, simulated: true, processed: false, addonApproved: false };
  sql.exec("UPDATE order_record SET addon_approved = 1, status = 'ADDON_APPROVED', version = version + 1 WHERE id = ?", ord.id);
  return { ok: true, simulated: true, processed: true, addonApproved: true, addonPaise: ord.addon_paise };
}

export function renderLabInvoice(sql, { orderId, amountPaise = 60000, taxPaise = 10800 }) {
  const total = Number(amountPaise) + Number(taxPaise);
  return {
    ok: true,
    simulated: true,
    watermarked: true,
    taxInvoiceLegal: false,
    pdf: buildWatermarkedPdf({
      title: `Demo Lab Receipt ${orderId}`,
      lines: [`Subtotal: INR ${(amountPaise / 100).toFixed(2)}`, `Fixture GST: INR ${(taxPaise / 100).toFixed(2)}`, `Total: INR ${(total / 100).toFixed(2)}`]
    }),
    totalPaise: total
  };
}

export function checkAnnualPackage({ packageActive = true, usedCount = 0, limit = 1, excluded = false }) {
  if (!packageActive || excluded || usedCount >= limit) {
    return { ok: true, simulated: true, eligible: false, remaining: Math.max(0, limit - usedCount) };
  }
  return { ok: true, simulated: true, eligible: true, remaining: limit - usedCount };
}

export function releaseVisitSummary(sql, { visitId, subjectPersonId, actorRole = "CLINICIAN", now = Date.now() }) {
  requireRole(actorRole, ["CLINICIAN", "SUPERVISOR"]);
  const v = sql.exec("SELECT * FROM h_visit WHERE id = ? AND subject_person_id = ?", visitId, subjectPersonId).toArray()[0] ?? null;
  if (!v) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found for subject");
  const docId = newHandle("RXS", 6);
  sql.exec(
    "INSERT INTO h_doc_store (id, subject_person_id, doc_type, title, content_json, created_at) VALUES (?, ?, 'VISIT_SUMMARY', ?, ?, ?)",
    docId, subjectPersonId, `Signed Fictional Visit Summary ${v.id}`, JSON.stringify({ lines: [`Visit: ${v.id}`, `Signed by: ${actorRole}`, "Fictional administrative summary"] }), now
  );
  return { ok: true, simulated: true, docId, signedBy: actorRole };
}
