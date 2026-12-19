const IST_OFFSET_MS = 330 * 60000;

const CLINIC_IST_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true
});

/**
 * Format UTC epoch milliseconds in Asia/Kolkata with year and IST suffix.
 * Example: `5 Jan 2027, 8:00 AM IST`.
 * @param {number} ms
 * @returns {string}
 */
export function formatClinicIST(ms) {
  const parts = CLINIC_IST_FORMATTER.formatToParts(ms);
  const byType = Object.create(null);
  for (const p of parts) {
    byType[p.type] = p.value;
  }
  const day = byType.day ?? "";
  const month = byType.month ?? "";
  const year = byType.year ?? "";
  const hour = byType.hour ?? "";
  const minute = byType.minute ?? "";
  const period = (byType.dayPeriod ?? "").toUpperCase();
  return `${day} ${month} ${year}, ${hour}:${minute} ${period} IST`;
}

/**
 * Format time-only in IST, e.g. `8:00 AM IST` or with full date `formatClinicIST`.
 */
export function formatTimeOnlyIST(ms) {
  const parts = CLINIC_IST_FORMATTER.formatToParts(ms);
  const byType = Object.create(null);
  for (const p of parts) byType[p.type] = p.value;
  return `${byType.hour ?? ""}:${byType.minute ?? ""} ${(byType.dayPeriod ?? "").toUpperCase()} IST`;
}

/**
 * Approved administrative preparation notes (version 1).
 */
export const PREP_NOTES_V1 = {
  CONSULT: "Please arrive 10 minutes early and bring your booking reference.",
  TEST: "Please bring your booking reference and existing test request. Contact reception for test-specific preparation."
};

export function getApprovedPrepNote(service, version = 1) {
  if (version !== 1) return PREP_NOTES_V1[service] ?? "";
  return PREP_NOTES_V1[service] ?? "";
}

/**
 * Convert UTC ms to local IST date string `YYYY-MM-DD`.
 */
export function toIstDateStr(ms) {
  const d = new Date(ms + IST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Convert local IST `YYYY-MM-DD`, hour, and minute to exact UTC epoch ms.
 */
export function istDateTimeToUtcMs(dateStr, hour = 0, minute = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr ?? ""));
  if (!m) return NaN;
  const utcMidnight = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour, minute, 0, 0);
  return utcMidnight - IST_OFFSET_MS;
}

const TEMPLATES = {
  en: {
    greeting: "Sahyog Demo Clinic · Would you like a consultation, a test appointment, or help from reception?",
    needIdentity: "Sahyog Demo Clinic · Please send your test pass as DEMO followed by the code, or ask for reception.",
    savedEnquiry: "Sahyog Demo Clinic · {enquiry} saved for {service}. Which date (YYYY-MM-DD) and period (morning or afternoon) do you prefer?",
    existingBooking: "Sahyog Demo Clinic · {enquiry} already has {visit} ({service}) on {time} at {resource} ({status}).",
    askDatePeriod: "Sahyog Demo Clinic · {enquiry} · Which local date (YYYY-MM-DD) and period (morning or afternoon) would you prefer?",
    offerSlots: "Sahyog Demo Clinic · {enquiry} · Available {service} times: {slots}. Reply with 1, 2, or 3 to hold, or More times, Change date, or Reception.",
    noSlots: "Sahyog Demo Clinic · {enquiry} · No matching slots on {date}. Next open date is {nextDate}. Reply with that date or Waitlist or Reception.",
    holdPrompt: "Sahyog Demo Clinic · {enquiry} · Held {service} on {time} at {resource} until {expires}. Reply {action} {code} within 5 minutes to confirm, or NO.",
    bookedConfirmed: "Sahyog Demo Clinic · Confirmed {visit} for {service} on {time} at {resource}. Note: {prep}",
    movedConfirmed: "Sahyog Demo Clinic · Moved to {visit} ({service}) on {time} at {resource}. Note: {prep}",
    cancelledConfirmed: "Sahyog Demo Clinic · Cancelled {visit}.",
    wrongCode: "Sahyog Demo Clinic · Code did not match. Reply {action} {code} or NO. ({remaining} attempts left)",
    holdReleased: "Sahyog Demo Clinic · Hold expired or released. Ask for fresh times when ready.",
    declined: "Sahyog Demo Clinic · Action cancelled; no booking changed. Ask for new times or reception anytime.",
    handoff: "Sahyog Demo Clinic · {enquiry} · A receptionist will review this shortly. No clinical advice is given here.",
    consentUpdated: "Sahyog Demo Clinic · Outreach preferences updated ({summary}).",
    stopped: "Sahyog Demo Clinic · Automated outreach permissions revoked. Existing bookings remain intact.",
    recallStarted: "Sahyog Demo Clinic · Follow-up enquiry {enquiry} saved for {service}. Which date (YYYY-MM-DD) and period do you prefer?",
    dayBeforeDraft: "Your visit is tomorrow at {time}. Reply CHANGE or CANCEL if needed.",
    noShowDraft: "Would you like another appointment? Reply REBOOK.",
    reportReadyDraft: "An update is available. Please contact reception with your reference.",
    retestDraft: "Reception has a follow-up invitation. Reply BOOK AGAIN or STOP.",
    urgentEmergency: "Sahyog Demo Clinic · This chat cannot handle urgent medical emergencies. Please seek emergency medical care immediately and do not wait for this chat.",
    clinicalBoundary: "Sahyog Demo Clinic · I cannot give medical advice or recommend clinical tests. I have logged request {workId} for reception review.",
    staffLoggedOnly: "I've logged request {workId} for reception.",
    staffLoggedWithPrompt: "I've logged request {workId} for reception. I can still help with your appointment. {prompt}",
    mutedAck: "Sahyog Demo Clinic · Automated replies are now muted ({workId}). Only staff can review or resume updates.",
    wrongPersonLocked: "Sahyog Demo Clinic · Profile access has been locked ({workId}) for verification. Please ask reception for assistance.",
    historyForgotten: "Sahyog Demo Clinic · Your optional history has been cleared. Active appointments remain intact.",
    prefsForgotten: "Sahyog Demo Clinic · Your saved language and period preferences have been cleared.",
    memoryAskConsent: "Would you like me to remember your language and period preferences for next time? Reply YES REMEMBER or NO.",
    v2Greeting: "Sahyog Demo Clinic · Hello! I can help book or reschedule a consultation or test, check an existing visit, or answer hospital timing, parking, and entry questions."
  },
  hi: {
    greeting: "सहयोग डेमो क्लिनिक · क्या आप परामर्श (consultation), जांच (test), या रिसेप्शन की मदद चाहते हैं?",
    needIdentity: "सहयोग डेमो क्लिनिक · कृपया DEMO के बाद अपना टेस्ट कोड भेजें या रिसेप्शन से बात करें।",
    savedEnquiry: "सहयोग डेमो क्लिनिक · {enquiry} ({service}) दर्ज हो गया है। आप कौन-सी तारीख (YYYY-MM-DD) और सुबह या दोपहर चाहते हैं?",
    existingBooking: "सहयोग डेमो क्लिनिक · {enquiry} के लिए पहले से {visit} ({service}) {time} पर {resource} ({status}) में दर्ज है।",
    askDatePeriod: "सहयोग डेमो क्लिनिक · {enquiry} · कृपया तारीख (YYYY-MM-DD) और सुबह या दोपहर बताएं।",
    offerSlots: "सहयोग डेमो क्लिनिक · {enquiry} · उपलब्ध {service} समय: {slots}। होल्ड करने के लिए 1, 2 या 3 भेजें, या More times, Change date या Reception कहें।",
    noSlots: "सहयोग डेमो क्लिनिक · {enquiry} · {date} को कोई स्लॉट नहीं है। अगली उपलब्ध तारीख {nextDate} है। वह तारीख, Waitlist या Reception भेजें।",
    holdPrompt: "सहयोग डेमो क्लिनिक · {enquiry} · {service} {time} ({resource}) पर {expires} तक होल्ड है। पुष्टि के लिए 5 मिनट में {action} {code} या NO भेजें।",
    bookedConfirmed: "सहयोग डेमो क्लिनिक · {visit} ({service}) {time} पर {resource} में पक्का हो गया। नोट: {prep}",
    movedConfirmed: "सहयोग डेमो क्लिनिक · नया समय {visit} ({service}) {time} पर {resource} में पक्का हुआ। नोट: {prep}",
    cancelledConfirmed: "सहयोग डेमो क्लिनिक · {visit} रद्द कर दिया गया।",
    wrongCode: "सहयोग डेमो क्लिनिक · कोड मेल नहीं खाया। {action} {code} या NO भेजें। ({remaining} प्रयास शेष)",
    holdReleased: "सहयोग डेमो क्लिनिक · होल्ड समाप्त हो गया। नए समय के लिए पूछें।",
    declined: "सहयोग डेमो क्लिनिक · अनुरोध रद्द; कोई बदलाव नहीं हुआ।",
    handoff: "सहयोग डेमो क्लिनिक · {enquiry} · रिसेप्शन जल्द ही इसकी समीक्षा करेगा।",
    consentUpdated: "सहयोग डेमो क्लिनिक · संपर्क प्राथमिकताएं अपडेट हुईं ({summary})।",
    stopped: "सहयोग डेमो क्लिनिक · सभी आउटरीच अनुमतियाँ हटा दी गई हैं। मौजूदा बुकिंग सुरक्षित है।",
    recallStarted: "सहयोग डेमो क्लिनिक · फॉलो-अप अनुरोध {enquiry} ({service}) दर्ज हुआ। कृपया तारीख और समय बताएं।",
    dayBeforeDraft: "आपकी विज़िट कल {time} पर है। ज़रूरत हो तो CHANGE या CANCEL भेजें।",
    noShowDraft: "क्या आप दूसरी अपॉइंटमेंट चाहते हैं? REBOOK भेजें।",
    reportReadyDraft: "एक अपडेट उपलब्ध है। कृपया अपने संदर्भ के साथ रिसेप्शन से संपर्क करें।",
    retestDraft: "रिसेप्शन की ओर से फॉलो-अप निमंत्रण है। BOOK AGAIN या STOP भेजें।",
    urgentEmergency: "सहयोग डेमो क्लिनिक · यह चैट आपातकालीन चिकित्सीय सहायता के लिए नहीं है। कृपया तुरंत नज़दीकी आपातकालीन चिकित्सा सेवा लें और इस चैट का इंतज़ार न करें।",
    clinicalBoundary: "सहयोग डेमो क्लिनिक · मैं चिकित्सकीय सलाह या जांच सुझाव नहीं दे सकता। मैंने रिसेप्शन समीक्षा के लिए अनुरोध {workId} दर्ज किया है।",
    staffLoggedOnly: "मैंने रिसेप्शन के लिए अनुरोध {workId} दर्ज किया है।",
    staffLoggedWithPrompt: "मैंने रिसेप्शन के लिए अनुरोध {workId} दर्ज किया है। मैं आपकी अपॉइंटमेंट में अभी भी मदद कर सकता हूँ। {prompt}",
    mutedAck: "सहयोग डेमो क्लिनिक · स्वचालित उत्तर बंद कर दिए गए हैं ({workId})।",
    wrongPersonLocked: "सहयोग डेमो क्लिनिक · सत्यापन के लिए प्रोफ़ाइल लॉक कर दी गई है ({workId})।",
    historyForgotten: "सहयोग डेमो क्लिनिक · आपका वैकल्पिक इतिहास हटा दिया गया है। मौजूदा बुकिंग सुरक्षित हैं।",
    prefsForgotten: "सहयोग डेमो क्लिनिक · आपकी भाषा और समय प्राथमिकताएं हटा दी गई हैं।",
    memoryAskConsent: "क्या आप चाहते हैं कि मैं आपकी भाषा और समय प्राथमिकता याद रखूँ? YES REMEMBER या NO भेजें।",
    v2Greeting: "सहयोग डेमो क्लिनिक · नमस्ते! मैं परामर्श या जांच अपॉइंटमेंट बुक/बदलने या अस्पताल की जानकारी देने में मदद कर सकता हूँ।"
  },
  te: {
    greeting: "సహయోగ్ డెమో క్లినిక్ · మీకు కన్సల్టేషన్, టెస్ట్ అపాయింట్‌మెంట్, లేదా రిసెప్షన్ సహాయం కావాలా?",
    needIdentity: "సహయోగ్ డెమో క్లినిక్ · దయచేసి DEMO తర్వాత మీ టెస్ట్ కోడ్ పంపండి లేదా రిసెప్షన్‌ను అడగండి.",
    savedEnquiry: "సహయోగ్ డెమో క్లినిక్ · {enquiry} ({service}) నమోదైంది. మీకు ఏ తేదీ (YYYY-MM-DD) మరియు ఉదయం లేదా మధ్యాహ్నం కావాలి?",
    existingBooking: "సహయోగ్ డెమో క్లినిక్ · {enquiry} కోసం ఇప్పటికే {visit} ({service}) {time} కు {resource} ({status}) లో ఉంది.",
    askDatePeriod: "సహయోగ్ డెమో క్లినిక్ · {enquiry} · దయచేసి తేదీ (YYYY-MM-DD) మరియు ఉదయం లేదా మధ్యాహ్నం చెప్పండి.",
    offerSlots: "సహయోగ్ డెమో క్లినిక్ · {enquiry} · అందుబాటులో ఉన్న {service} సమయాలు: {slots}. హోల్డ్ చేయడానికి 1, 2 లేదా 3 పంపండి, లేదా More times, Change date, Reception చెప్పండి.",
    noSlots: "సహయోగ్ డెమో క్లినిక్ · {enquiry} · {date} న స్లాట్లు లేవు. తదుపరి తేదీ {nextDate}. ఆ తేదీ, Waitlist లేదా Reception పంపండి.",
    holdPrompt: "సహయోగ్ డెమో క్లినిక్ · {enquiry} · {service} {time} ({resource}) వద్ద {expires} వరకు హోల్డ్ అయింది. 5 నిమిషాల్లో {action} {code} లేదా NO పంపండి.",
    bookedConfirmed: "సహయోగ్ డెమో క్లినిక్ · {visit} ({service}) {time} కు {resource} లో ఖరారైంది. సూచన: {prep}",
    movedConfirmed: "సహయోగ్ డెమో క్లినిక్ · {visit} ({service}) {time} కు {resource} లోకి మార్చబడింది. సూచన: {prep}",
    cancelledConfirmed: "సహయోగ్ డెమో క్లినిక్ · {visit} రద్దు చేయబడింది.",
    wrongCode: "సహయోగ్ డెమో క్లినిక్ · కోడ్ సరిపోలలేదు. {action} {code} లేదా NO పంపండి. ({remaining} అవకాశాలు మిగిలాయి)",
    holdReleased: "సహయోగ్ డెమో క్లినిక్ · హోల్డ్ గడువు ముగిసింది. కొత్త సమయాల కోసం అడగండి.",
    declined: "సహయోగ్ డెమో క్లినిక్ · చర్య రద్దు చేయబడింది; మార్పు లేదు.",
    handoff: "సహయోగ్ డెమో క్లినిక్ · {enquiry} · రిసెప్షన్ త్వరలో పరిశీలిస్తుంది.",
    consentUpdated: "సహయోగ్ డెమో క్లినిక్ · అనుమతులు నవీకరించబడ్డాయి ({summary}).",
    stopped: "సహయోగ్ డెమో క్లినిక్ · అవుట్‌రీచ్ అనుమతులు తొలగించబడ్డాయి. ప్రస్తుత బుకింగ్ కొనసాగుతుంది.",
    recallStarted: "సహయోగ్ డెమో క్లినిక్ · ఫాలో-అప్ ఎంక్వైరీ {enquiry} ({service}) నమోదైంది. తేదీ మరియు సమయం చెప్పండి.",
    dayBeforeDraft: "మీ విజిట్ రేపు {time} కు ఉంది. అవసరమైతే CHANGE లేదా CANCEL పంపండి.",
    noShowDraft: "మరో అపాయింట్‌మెంట్ కావాలా? REBOOK పంపండి.",
    reportReadyDraft: "అప్‌డేట్ అందుబాటులో ఉంది. దయచేసి మీ రిఫరెన్స్‌తో రిసెప్షన్‌ను సంప్రదించండి.",
    retestDraft: "రిసెప్షన్ నుండి ఫాలో-అప్ ఆహ్వానం ఉంది. BOOK AGAIN లేదా STOP పంపండి.",
    urgentEmergency: "సహయోగ్ డెమో క్లినిక్ · ఇది అత్యవసర వైద్య సహాయానికి కాదు. దయచేసి వెంటనే అత్యవసర వైద్య సహాయం తీసుకోండి, ఈ చాట్ కోసం వేచి ఉండకండి.",
    clinicalBoundary: "సహయోగ్ డెమో క్లినిక్ · నేను వైద్య సలహా లేదా పరీక్షల సూచన ఇవ్వలేను. రిసెప్షన్ పరిశీలన కోసం అభ్యర్థన {workId} నమోదు చేశాను.",
    staffLoggedOnly: "రిసెప్షన్ కోసం అభ్యర్థన {workId} నమోదు చేశాను.",
    staffLoggedWithPrompt: "రిసెప్షన్ కోసం అభ్యర్థన {workId} నమోదు చేశాను. మీ అపాయింట్‌మెంట్‌తో ఇంకా సహాయం చేయగలను. {prompt}",
    mutedAck: "సహయోగ్ డెమో క్లినిక్ · ఆటోమేటెడ్ రిప్లైలు ఆపివేయబడ్డాయి ({workId}).",
    wrongPersonLocked: "సహయోగ్ డెమో క్లినిక్ · ధృవీకరణ కోసం ప్రొఫైల్ లాక్ చేయబడింది ({workId}).",
    historyForgotten: "సహయోగ్ డెమో క్లినిక్ · మీ చరిత్ర తొలగించబడింది. ప్రస్తుత బుకింగ్‌లు కొనసాగుతాయి.",
    prefsForgotten: "సహయోగ్ డెమో క్లినిక్ · మీ భాష మరియు సమయ ప్రాధాన్యతలు తొలగించబడ్డాయి.",
    memoryAskConsent: "మీ భాష మరియు సమయ ప్రాధాన్యతను గుర్తుంచుకోవాలా? YES REMEMBER లేదా NO పంపండి.",
    v2Greeting: "సహయోగ్ డెమో క్లినిక్ · నమస్కారం! కన్సల్టేషన్ లేదా టెస్ట్ బుకింగ్, సమయం మార్పు లేదా ఆసుపత్రి సమాచారం కోసం సహాయం చేయగలను."
  }
};

/**
 * Render a localized clinic template with trusted server substitutions.
 */
export function renderClinicCopy(lang, key, vars = {}) {
  const dict = TEMPLATES[lang] ?? TEMPLATES.en;
  const tpl = dict[key] ?? TEMPLATES.en[key] ?? "";
  return tpl.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) =>
    Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : ""
  );
}
