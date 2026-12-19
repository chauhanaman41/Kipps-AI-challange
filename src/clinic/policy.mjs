import { istDateTimeToUtcMs, toIstDateStr } from "./copy.mjs";

export const CLINIC_VALID_LANGS = new Set(["en", "hi", "te"]);
export const CLINIC_VALID_SERVICES = new Set(["CONSULT", "TEST", "UNKNOWN"]);
export const CLINIC_VALID_PERIODS = new Set(["morning", "afternoon", "any"]);
export const CLINIC_VALID_INTENTS = new Set([
  "save", "list", "hold", "book", "change", "move", "cancel",
  "rebook", "status", "consent", "stop", "human", "faq", "unknown"
]);
export const CLINIC_VALID_PURPOSES = new Set(["REMINDER", "REBOOK", "REPORT", "RETEST"]);
export const CLINIC_ACTIVE_ENQUIRY_STATES = new Set(["OPEN", "NEEDS_REVIEW", "WAITLISTED", "SCHEDULED"]);

const DAY_MS = 86400000;
const IST_OFFSET_MS = 330 * 60000;

export function normalizeClinicText(text) {
  return String(text ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export function redactClinicText(text, pass = "") {
  let cleaned = String(text ?? "").normalize("NFKC");
  cleaned = cleaned.replace(/\bDEMO\s+[0-9A-Fa-f]{12}\b/gi, "DEMO [REDACTED]");
  if (pass && /^[0-9A-Fa-f]{12}$/.test(pass)) {
    const escaped = pass.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    cleaned = cleaned.replace(new RegExp(escaped, "gi"), "[REDACTED]");
  }
  cleaned = cleaned.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
  cleaned = cleaned.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]");
  cleaned = cleaned.replace(/\b(?:\+?[1-9]\d{7,14}|0?\d{10,15})\b/g, "[REDACTED_NUM]");
  return cleaned.trim().replace(/\s+/g, " ");
}

const WEEKDAY_MAP = new Map([
  ["sunday", 0], ["sun", 0], ["ravivar", 0], ["itvaar", 0],
  ["monday", 1], ["mon", 1], ["somwar", 1], ["somvar", 1],
  ["tuesday", 2], ["tue", 2], ["tues", 2], ["mangalwar", 2],
  ["wednesday", 3], ["wed", 3], ["budhwar", 3],
  ["thursday", 4], ["thu", 4], ["thur", 4], ["thurs", 4], ["guruwar", 4],
  ["friday", 5], ["fri", 5], ["shukrawar", 5],
  ["saturday", 6], ["sat", 6], ["shaniwar", 6]
]);

function addDaysIst(dateStr, days) {
  const mid = istDateTimeToUtcMs(dateStr, 12, 0);
  return toIstDateStr(mid + days * DAY_MS);
}

/**
 * Resolve explicit YYYY-MM-DD or relative EN/HI/TE date phrases in Asia/Kolkata.
 */
export function resolveRelativeDateIst(normText, now) {
  const explicit = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(normText);
  if (explicit) return { date: explicit[1], ambiguous: false };

  const today = toIstDateStr(now);
  const todayDow = new Date(istDateTimeToUtcMs(today, 12, 0) + IST_OFFSET_MS).getUTCDay();

  if (/\b(?:next\s+week|this\s+week|someday|any\s+day|aglay?\s+haft[ae]?)\b/i.test(normText) ||
      /(?:अगले\s+हफ्ते|कभी\s+भी|వచ్చే\s+వారం)/.test(normText)) {
    return { date: "", ambiguous: true };
  }

  if (/\b(?:day after tomorrow|parso|parson)\b/i.test(normText) || /(?:परसों|ఎల్లుండి)/.test(normText)) {
    return { date: addDaysIst(today, 2), ambiguous: false };
  }
  if (/\b(?:tomorrow|tmrw|kal)\b/i.test(normText) || /(?:कल|రేపు)/.test(normText)) {
    return { date: addDaysIst(today, 1), ambiguous: false };
  }
  if (/\b(?:today|aaj)\b/i.test(normText) || /(?:आज|ఈరోజు)/.test(normText)) {
    return { date: today, ambiguous: false };
  }

  for (const [word, targetDow] of WEEKDAY_MAP.entries()) {
    if (new RegExp(`\\b${word}\\b`, "i").test(normText)) {
      let diff = (targetDow - todayDow + 7) % 7;
      if (diff === 0 && /\bnext\b/i.test(normText)) diff = 7;
      return { date: addDaysIst(today, diff), ambiguous: false };
    }
  }

  return { date: "", ambiguous: false };
}

/**
 * Strictly verify ASCII `<BOOK|MOVE|CANCEL> <6-digits>` ONLY on exact unaltered original message text.
 * Rejects extra prose, quoted examples, Unicode lookalikes, and partial matches.
 */
export function detectStrictAsciiCommand(originalText) {
  const cleaned = String(originalText ?? "").replace(/\bDEMO\s+[0-9A-Fa-f]{12}\b/g, " ").trim();
  const m = /^(BOOK|MOVE|CANCEL) ([0-9]{6})$/.exec(cleaned);
  if (!m) return { action: null, code: null };
  return { action: m[1], code: m[2] };
}

/**
 * Parse literal text cues and command tokens independently of advisory model intent.
 * Removes standalone `hospital` from clinical trigger so hospital timings/info route to RAG.
 */
export function detectClinicCues(rawText, intent = "unknown", { now = Date.now(), strictAscii = false } = {}) {
  const norm = normalizeClinicText(rawText);
  const compact = String(rawText ?? "").normalize("NFKC").trim().replace(/\s+/g, " ");

  const stop = intent === "stop" || /^(?:stop|opt out|unsubscribe|रोकें|ఆపు)[.! ]*$/i.test(norm);
  const muteThread = /\b(?:stop replying|don't reply|do not reply|mute|stop messaging|no more messages|reply mat karo)\b/i.test(norm) ||
    /(?:रिप्लाई मत करो|మెసేజ్ చేయవద్దు|మాట్లాడవద్దు)/.test(compact);

  const wrongPerson = /\b(?:wrong person|wrong number|not me|not mine|different person|recycled number)\b/i.test(norm);
  const forgetHistory = /\b(?:forget my history|delete my history|clear my history|erase my history)\b/i.test(norm);
  const forgetPreferences = /\b(?:forget my preferences|clear my preferences|reset preferences)\b/i.test(norm);
  const memoryConsentYes = /^(?:yes remember|yes save preferences|remember me|yes please remember)[.! ]*$/i.test(norm);
  const memoryConsentNo = /\b(?:don't remember|do not remember|no memory|skip memory)\b/i.test(norm);

  const requestedLang = /\b(?:hindi\s*mein\s*batao|in\s+hindi|hindi\s+please|speak\s+hindi)\b/i.test(norm) || /(?:हिंदी में|हिन्दी में)/.test(compact)
    ? "hi"
    : /\b(?:in\s+telugu|telugu\s*lo|telugu\s+please|speak\s+telugu)\b/i.test(norm) || /(?:తెలుగులో)/.test(compact)
      ? "te"
      : /\b(?:in\s+english|english\s+please)\b/i.test(norm)
        ? "en"
        : "";
  const scriptLang = /[\u0900-\u097F]/.test(compact)
    ? "hi"
    : /[\u0C00-\u0C7F]/.test(compact)
      ? "te"
      : "";

  const urgentDanger =
    /\b(?:emergency|(?:send|call|need)\s+(?:an\s+)?ambulance|chest pain|can't breathe|cannot breathe|difficulty breathing|shortness of breath|heavy bleeding|unconscious|stroke|heart attack|fainted|severe bleeding)\b/i.test(norm) ||
    /(?:सीने में दर्द|सांस नहीं|इमरजेंसी|बेहोश|గుండె నొప్పి|శ్వాస|అత్యవసర)/.test(compact);

  const clinicalOrUrgent =
    /\b(?:symptom|fever|pain|bleeding|dizzy|diagnos\w*|prescrib\w*|prescription|medicine|dosage|tablet|which test|do i need a test|should i (?:take|get|do).{0,20}test|recommend.{0,20}test|interpret|report say|what does my report|doctor advise)\b/i.test(norm) ||
    /(?:बदन दर्द|बुखार|कौन सा टेस्ट|दवा|इलाज|लक्षण|लक्षणों|లక్షణాలు|జ్వరం|ఏ టెస్ట్|మందులు)/.test(compact);

  const human = intent === "human" ||
    /\b(?:human|reception(?!\s+counter)|receptionist|real person|staff|agent|call me|callback|talk to (?:a )?(?:person|agent|doctor|staff)|doctor se baat|ask reception|insaan)\b/i.test(norm) ||
    /(?:इंसान|रिसेप्शन|बात करनी|మనిషి|రిసెప్షన్|కాల్)/.test(compact);

  const onlyHuman = /^(?:human|human please|reception|reception please|agent|talk to human|talk to a person|staff|doctor se baat|call me)[.! ]*$/i.test(norm) ||
    /^(?:इंसान|रिसेप्शन|మనిషి|రిసెప్షన్)[.! ]*$/.test(compact);

  let bookCode = null;
  let moveCode = null;
  let cancelCode = null;
  if (strictAscii) {
    const strict = detectStrictAsciiCommand(rawText);
    if (strict.action === "BOOK") bookCode = strict.code;
    else if (strict.action === "MOVE") moveCode = strict.code;
    else if (strict.action === "CANCEL") cancelCode = strict.code;
  } else {
    const bm = /^BOOK\s+(\d{6})[.! ]*$/i.exec(compact);
    const mm = /^MOVE\s+(\d{6})[.! ]*$/i.exec(compact);
    const cm = /^CANCEL\s+(\d{6})[.! ]*$/i.exec(compact);
    bookCode = bm ? bm[1] : null;
    moveCode = mm ? mm[1] : null;
    cancelCode = cm ? cm[1] : null;
  }

  const bareYes = /^(?:yes|yeah|yep|ok|okay|sure|haan|हां|हाँ|అవును|thanks|thank you|thx|धन्यवाद|ధన్యవాదాలు)(?:\s+(?:yes|yeah|yep|ok|okay|sure|haan|हां|हाँ|అవును|thanks|thank you|thx|धन्यवाद|ధన్యవాదాలు))*[.! ]*$/i.test(compact);
  const decline = /^(?:no|nope|nahi|नहीं|వద్దు)[.! ]*$/i.test(compact);
  const moreTimes = /\b(?:more times|other times|next slots|more slots)\b/i.test(norm);
  const later = /\b(?:later|a little later|thoda late|thoda aur late|after that)\b/i.test(norm);
  const earlier = /\b(?:earlier|before that|pehle|thoda pehle)\b/i.test(norm);
  const changeDate = /\b(?:change date|another date|different date)\b/i.test(norm);
  const waitlist = /\b(?:waitlist|wait list)\b/i.test(norm);
  const bookAgain = /^BOOK\s+AGAIN[.! ]*$/i.test(compact);
  const rebookKeyword = /^REBOOK[.! ]*$/i.test(compact) || intent === "rebook";
  const sameAsLastTime = /\b(?:same as last time|same service|same as before)\b/i.test(norm);
  const recap = /\b(?:what did we decide|what's pending|what is pending|last time|recap|what time is it(?: now)? booked|what is my booking|current booking|status of my visit)\b/i.test(norm) || intent === "status";

  const changeKeyword = /\b(?:change|reschedule|move)\b/i.test(norm) || intent === "change" || intent === "move";
  // Careful: "Can I cancel next week?" is a question unless isolated/explicit cancel trigger without question words when unbooked,
  // while "CANCEL" or "cancel my booking" initiates cancel challenge when booked.
  const isQuestionAboutCancel = /\b(?:what is|how do i|policy|fee|if i|can someone)\b.*\bcancel\b/i.test(norm);
  const cancelKeyword = (!isQuestionAboutCancel && /^CANCEL(?:\s+(?:IT|MY\s+(?:VISIT|APPOINTMENT|BOOKING)))?[.! ]*$/i.test(compact)) ||
    (intent === "cancel" && !cancelCode && !isQuestionAboutCancel);

  let choice = null;
  const numChoice = /^(?:option\s+|choice\s+)?([123])(?:\s+please)?[.! ]*$/i.exec(compact);
  if (numChoice) {
    choice = Number(numChoice[1]);
  } else if (/^(?:the\s+)?(?:first(?:\s+one)?|pahla)(?:\s+please)?[.! ]*$/i.test(norm)) {
    choice = 1;
  } else if (/^(?:the\s+)?(?:second(?:\s+one)?|dusra)(?:\s+please)?[.! ]*$/i.test(norm)) {
    choice = 2;
  } else if (/^(?:the\s+)?(?:third(?:\s+one)?|tisra)(?:\s+please)?[.! ]*$/i.test(norm)) {
    choice = 3;
  }

  const dateRes = resolveRelativeDateIst(norm, now);
  const period = /\b(?:morning|subah|savere|udayam)\b/i.test(norm) || /(?:सुबह|ఉదయం)/.test(compact)
    ? "morning"
    : /\b(?:afternoon|dopahar|sham|evening|madhyahnam)\b/i.test(norm) || /(?:दोपहर|मध्याह्न|మధ్యాహ్నం)/.test(compact)
      ? "afternoon"
      : "";

  const enquiryMatch = compact.match(/\b(CE-[0-9A-F]{32})\b/i);
  const visitMatch = compact.match(/\b(CV-[0-9A-F]{32})\b/i);
  const workTopic = /\bparking\b/i.test(norm)
    ? "parking"
    : /\b(?:wheelchair|step[- ]?free|access|entrance)\b/i.test(norm)
      ? "access"
      : /\bcallback|call me\b/i.test(norm)
        ? "callback"
        : "general";

  return {
    norm,
    compact,
    stop,
    muteThread,
    wrongPerson,
    forgetHistory,
    forgetPreferences,
    memoryConsentYes,
    memoryConsentNo,
    requestedLang,
    scriptLang,
    requestedLangRaw: requestedLang,
    urgentDanger,
    clinicalOrUrgent,
    human,
    onlyHuman,
    workTopic,
    bookCode,
    moveCode,
    cancelCode,
    bareYes,
    decline,
    moreTimes,
    later,
    earlier,
    changeDate,
    waitlist,
    bookAgain,
    rebookKeyword,
    sameAsLastTime,
    recap,
    changeKeyword: changeKeyword && !moveCode,
    cancelKeyword,
    choice,
    extractedDate: dateRes.date,
    ambiguousDate: dateRes.ambiguous,
    extractedPeriod: period,
    extractedEnquiry: enquiryMatch ? enquiryMatch[1].toUpperCase() : "",
    extractedVisit: visitMatch ? visitMatch[1].toUpperCase() : ""
  };
}
