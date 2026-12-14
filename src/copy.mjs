const IST_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  hour12: true
});

/**
 * Format UTC epoch milliseconds as `13 Dec, 2:30 PM IST`.
 * @param {number} ms
 * @returns {string}
 */
export function formatIST(ms) {
  const parts = IST_FORMATTER.formatToParts(ms);
  const byType = Object.create(null);
  for (const p of parts) {
    byType[p.type] = p.value;
  }
  const day = byType.day ?? "";
  const month = byType.month ?? "";
  const hour = byType.hour ?? "";
  const minute = byType.minute ?? "";
  const period = (byType.dayPeriod ?? "").toUpperCase();
  return `${day} ${month}, ${hour}:${minute} ${period} IST`;
}

/**
 * Format integer paise as Indian Rupees without decimal noise for whole rupees.
 * @param {number} paise
 * @returns {string}
 */
export function formatINR(paise) {
  const isWhole = paise % 100 === 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2
  }).format(paise / 100);
}

const TEMPLATES = {
  en: {
    header: "Northstar AI · {ticket} · Next update by {time}.",
    headerNoDue: "Northstar AI · {ticket}.",
    needIdentity: "Please send your test pass as DEMO followed by the code.",
    needOrder: "Which order is this about?",
    noMatch: "I couldn't verify that order. Please check the ID.",
    clarifyHelp: "What help do you need with your order?",
    trackingShipped: "{order} shipped. Last scan {scan}.",
    trackingEta: "ETA {eta}.",
    trackingStatus: "{order} status is {status}.",
    trackingDelivered: "{order} status is DELIVERED (delivered {delivered}).",
    cancelPrompt: "Cancel {order} for {amount}?",
    returnPrompt: "Request a return for {order}?",
    confirmation: "Reply CONFIRM {code} within 5 minutes or NO.",
    cancelled: "{order} cancelled. Refund {ref} is pending.",
    returnLogged: "Return request {ref} recorded.",
    ledger: "Paid {paid}. Store refund recorded {settled}. Pending {pending}.",
    ledgerRefs: "References: {refs}.",
    billing: "Paid {paid}. Store refund recorded {settled}. Net {net}. References: {refs}.",
    verification: "If resolved, reply FIXED {ticket}. Otherwise tell me what failed.",
    handoff: "A person needs to review this. We've saved your details.",
    toolFailure: "I couldn't verify the result. I'll request human help.",
    closed: "You confirmed the fix. {ticket} is closed.",
    missedDeadlineDraft: "We missed our update for {ticket}. A supervisor will review it. Next update by {time}.",
    reminderDraft: "Reminder for {ticket}: if resolved, reply FIXED {ticket}. Otherwise let us know what is still pending.",
    incidentDraft: "We detected a service issue affecting {model} ({fault}) for {ticket}. A supervisor is reviewing it. Next update by {time}.",
    incidentRestoredDraft: "The {model} ({fault}) issue for {ticket} is marked restored ({ref}). Please verify and reply FIXED {ticket} if resolved.",
    guidedResume: "Guided support started. Enter journey {journeyId} (v{version}) to continue. Reply HUMAN or STOP anytime.",
    journeyMenu: "Choose an action: {options}. Reply HUMAN or STOP anytime.",
    journeyCollectEvidence: "Share a synthetic evidence reference (e.g. PHOTO-01) and short defect description.",
    journeyCollectDiag: "Try guide {guideId}: {guideNote}. Reply Fixed, Still broken, or Human.",
    journeyCollectAddress: "Confirm whether an address review is needed (yes/no). Never send full private addresses.",
    journeyCollectBooking: "Available simulated 10-minute IST slots: {slots}. Pick slot 1, 2, or 3.",
    journeyStopped: "Guided flow stopped without closing {ticket}. Tell me how you would like to proceed.",
    channelWhatsAppOnly: "For security, order changes and guided actions continue on WhatsApp only. Open your WhatsApp ticket {ticket}.",
    publicIgReply: "We can look into this privately. Please keep order and payment details out of comments.",
    privateIgDm: "Open the support page to verify your demo session. You can ask for a person at any time.",
    appointmentReminderDraft: "Reminder for {ticket}: your simulated {resource} slot is at {time}.",
    warrantyDueDraft: "Warranty check for {ticket}: coverage ends on {time}. Open the diagnostic flow or book a review slot.",
    refundCheckDraft: "Refund follow-up for {ticket}: store refund {ref} was settled 48h ago. Did the funds arrive?",
    conversationEndedDraft: "Follow-up check for {ticket}: please confirm if your issue was resolved or let us know what remains.",
    callEndedDraft: "Callback summary for {ticket}: our call ended before resolution. Reply here or submit a guided claim.",
    anniversaryDraft: "Northstar synthetic milestone greeting for {customer}. Reply if you need assistance."
  },
  hi: {
    header: "Northstar AI · {ticket} · अगली जानकारी {time} तक मिलेगी।",
    headerNoDue: "Northstar AI · {ticket}।",
    needIdentity: "कृपया DEMO के बाद अपना टेस्ट कोड भेजें।",
    needOrder: "यह किस ऑर्डर के बारे में है?",
    noMatch: "ऑर्डर की पुष्टि नहीं हुई। कृपया नंबर जाँचें।",
    clarifyHelp: "आपको अपने ऑर्डर के बारे में क्या मदद चाहिए?",
    trackingShipped: "{order} भेज दिया गया है। आखिरी स्कैन {scan} पर हुआ।",
    trackingEta: "अनुमानित डिलीवरी {eta}।",
    trackingStatus: "{order} की स्थिति {status} है।",
    trackingDelivered: "{order} की स्थिति DELIVERED है (डिलीवरी {delivered})।",
    cancelPrompt: "क्या {amount} का ऑर्डर {order} रद्द करें?",
    returnPrompt: "क्या {order} की वापसी का अनुरोध दर्ज करें?",
    confirmation: "5 मिनट में CONFIRM {code} या NO भेजें।",
    cancelled: "{order} रद्द हो गया। रिफ़ंड {ref} अभी लंबित है।",
    returnLogged: "वापसी का अनुरोध {ref} दर्ज हुआ।",
    ledger: "भुगतान {paid}। स्टोर में दर्ज रिफ़ंड {settled}। लंबित {pending}।",
    ledgerRefs: "संदर्भ: {refs}।",
    billing: "भुगतान {paid}। स्टोर में दर्ज रिफ़ंड {settled}। शुद्ध {net}। संदर्भ: {refs}।",
    verification: "समस्या हल हुई तो FIXED {ticket} भेजें। नहीं तो बताएं कि क्या बाकी है।",
    handoff: "हमारी टीम इस मामले की जाँच करेगी। आपकी जानकारी दर्ज हो गई है।",
    toolFailure: "नतीजे की पुष्टि नहीं हुई। मैं टीम से मदद माँगूँगा।",
    closed: "आपकी पुष्टि के बाद {ticket} बंद किया गया।",
    missedDeadlineDraft: "{ticket} के लिए हमारा अपडेट समय चूक गया है। सुपरवाइज़र इसकी समीक्षा करेंगे। अगली जानकारी {time} तक मिलेगी।",
    reminderDraft: "{ticket} के लिए अनुस्मारक: समस्या हल हुई तो FIXED {ticket} भेजें, अन्यथा बताएं कि क्या बाकी है।",
    incidentDraft: "{ticket} पर {model} ({fault}) से जुड़ी सेवा समस्या मिली है। सुपरवाइज़र समीक्षा कर रहे हैं। अगली जानकारी {time} तक मिलेगी।",
    incidentRestoredDraft: "{ticket} के लिए {model} ({fault}) समस्या बहाल हो गई है ({ref})। कृपया जाँचें और हल हो तो FIXED {ticket} भेजें।",
    guidedResume: "गाइडेड सहायता शुरू हुई। जारी रखने के लिए जर्नी {journeyId} (v{version}) दर्ज करें। कभी भी HUMAN या STOP भेजें।",
    journeyMenu: "विकल्प चुनें: {options}। कभी भी HUMAN या STOP भेजें।",
    journeyCollectEvidence: "सिंथेटिक साक्ष्य संदर्भ (जैसे PHOTO-01) और संक्षिप्त विवरण भेजें।",
    journeyCollectDiag: "गाइड {guideId} आज़माएँ: {guideNote}। Fixed, Still broken, या Human भेजें।",
    journeyCollectAddress: "पुष्टि करें कि पता समीक्षा आवश्यक है (yes/no)। पूरा निजी पता न भेजें।",
    journeyCollectBooking: "उपलब्ध सिम्युलेटेड IST स्लॉट: {slots}। स्लॉट 1, 2, या 3 चुनें।",
    journeyStopped: "{ticket} बंद किए बिना गाइडेड फ़्लो रोका गया। बताएं आपको क्या मदद चाहिए।",
    channelWhatsAppOnly: "सुरक्षा के लिए ऑर्डर बदलाव केवल WhatsApp पर जारी रहेंगे। अपना WhatsApp टिकट {ticket} खोलें।",
    publicIgReply: "हम निजी रूप से इसकी जाँच कर सकते हैं। कृपया टिप्पणियों में ऑर्डर और भुगतान विवरण न लिखें।",
    privateIgDm: "अपना डेमो सत्र सत्यापित करने के लिए सहायता पृष्ठ खोलें। आप कभी भी व्यक्ति से बात कर सकते हैं।",
    appointmentReminderDraft: "{ticket} के लिए अनुस्मारक: आपका सिम्युलेटेड {resource} स्लॉट {time} पर है।",
    warrantyDueDraft: "{ticket} वारंटी जाँच: कवरेज {time} को समाप्त होता है। डायग्नोस्टिक फ़्लो या स्लॉट बुक करें।",
    refundCheckDraft: "{ticket} रिफ़ंड फ़ॉलो-अप: स्टोर रिफ़ंड {ref} 48 घंटे पहले निपटाया गया। क्या राशि प्राप्त हुई?",
    conversationEndedDraft: "{ticket} फ़ॉलो-अप: कृपया पुष्टि करें कि समस्या हल हुई या क्या बाकी है।",
    callEndedDraft: "{ticket} कॉल सारांश: कॉल समाधान से पहले समाप्त हुई। यहाँ उत्तर दें या क्लेम दर्ज करें।",
    anniversaryDraft: "{customer} के लिए सिंथेटिक वर्षगाँठ शुभकामना। सहायता के लिए उत्तर दें।"
  },
  te: {
    header: "Northstar AI · {ticket} · తదుపరి సమాచారం {time} లోపు అందిస్తాం.",
    headerNoDue: "Northstar AI · {ticket}.",
    needIdentity: "దయచేసి DEMO తర్వాత మీ టెస్ట్ కోడ్ పంపండి.",
    needOrder: "ఇది ఏ ఆర్డర్ గురించి?",
    noMatch: "ఆ ఆర్డర్‌ను నిర్ధారించలేకపోయాను. దయచేసి నంబరు చూడండి.",
    clarifyHelp: "మీ ఆర్డర్ గురించి మీకు ఏ సహాయం కావాలి?",
    trackingShipped: "{order} పంపించాం. చివరి స్కాన్ {scan}.",
    trackingEta: "అంచనా డెలివరీ {eta}.",
    trackingStatus: "{order} స్థితి {status}.",
    trackingDelivered: "{order} స్థితి DELIVERED ({delivered} నాడు డెలివరీ అయింది).",
    cancelPrompt: "{amount} విలువైన {order} రద్దు చేయాలా?",
    returnPrompt: "{order} కోసం రిటర్న్ అభ్యర్థన నమోదు చేయాలా?",
    confirmation: "5 నిమిషాల్లో CONFIRM {code} లేదా NO పంపండి.",
    cancelled: "{order} రద్దయింది. రిఫండ్ {ref} ఇంకా పెండింగ్‌లో ఉంది.",
    returnLogged: "రిటర్న్ అభ్యర్థన {ref} నమోదైంది.",
    ledger: "చెల్లించినది {paid}. స్టోర్‌లో నమోదైన రిఫండ్ {settled}. పెండింగ్ {pending}.",
    ledgerRefs: "రిఫరెన్సులు: {refs}.",
    billing: "చెల్లించినది {paid}. స్టోర్‌లో నమోదైన రిఫండ్ {settled}. నికర మొత్తం {net}. రిఫరెన్సులు: {refs}.",
    verification: "సమస్య తీరితే FIXED {ticket} పంపండి. లేదంటే ఇంకేం సమస్య ఉందో చెప్పండి.",
    handoff: "మా బృందం దీన్ని పరిశీలించాలి. మీ వివరాలు నమోదు చేశాం.",
    toolFailure: "ఫలితాన్ని నిర్ధారించలేకపోయాను. మా బృందం సహాయం కోరుతాను.",
    closed: "మీ నిర్ధారణతో {ticket} ముగించాం.",
    missedDeadlineDraft: "{ticket} కోసం మా అప్‌డేట్ సమయం దాటింది. సూపర్‌వైజర్ దీన్ని పరిశీలిస్తారు. తదుపరి సమాచారం {time} లోపు అందిస్తాం.",
    reminderDraft: "{ticket} కోసం గుర్తుచేస్తున్నాం: సమస్య తీరితే FIXED {ticket} పంపండి, లేదంటే ఇంకేం పెండింగ్‌లో ఉందో చెప్పండి.",
    incidentDraft: "{ticket} పై {model} ({fault}) కు సంబంధించిన సర్వీస్ సమస్య గుర్తించబడింది. సూపర్‌వైజర్ పరిశీలిస్తున్నారు. తదుపరి సమాచారం {time} లోపు అందిస్తాం.",
    incidentRestoredDraft: "{ticket} కోసం {model} ({fault}) సమస్య పునరుద్ధరించబడింది ({ref}). దయచేసి పరిశీలించి FIXED {ticket} పంపండి.",
    guidedResume: "గైడెడ్ సహాయం ప్రారంభమైంది. కొనసాగడానికి జర్నీ {journeyId} (v{version}) నమోదు చేయండి. ఎప్పుడైనా HUMAN లేదా STOP పంపండి.",
    journeyMenu: "చర్యను ఎంచుకోండి: {options}. ఎప్పుడైనా HUMAN లేదా STOP పంపండి.",
    journeyCollectEvidence: "సింథటిక్ సాక్ష్య రిఫరెన్స్ (ఉదా. PHOTO-01) మరియు చిన్న వివరణ పంపండి.",
    journeyCollectDiag: "గైడ్ {guideId} ప్రయత్నించండి: {guideNote}. Fixed, Still broken, లేదా Human పంపండి.",
    journeyCollectAddress: "చిరునామా సమీక్ష అవసరమా (yes/no) నిర్ధారించండి. పూర్తి వ్యక్తిగత చిరునామా పంపవద్దు.",
    journeyCollectBooking: "అందుబాటులో ఉన్న సిమ్యులేటెడ్ IST స్లాట్‌లు: {slots}. స్లాట్ 1, 2, లేదా 3 ఎంచుకోండి.",
    journeyStopped: "{ticket} మూసివేయకుండా గైడెడ్ ఫ్లో ఆపివేశాం. మీకు ఏ సహాయం కావాలో చెప్పండి.",
    channelWhatsAppOnly: "భద్రత కోసం ఆర్డర్ మార్పులు WhatsApp లో మాత్రమే కొనసాగుతాయి. మీ WhatsApp టికెట్ {ticket} తెరవండి.",
    publicIgReply: "మేము దీన్ని ప్రైవేట్‌గా పరిశీలిస్తాము. దయచేసి కామెంట్లలో ఆర్డర్ మరియు చెల్లింపు వివరాలు పెట్టవద్దు.",
    privateIgDm: "మీ డెమో సెషన్ ధృవీకరించడానికి సపోర్ట్ పేజీ తెరవండి. మీరు ఎప్పుడైనా మానవ సహాయం కోరవచ్చు.",
    appointmentReminderDraft: "{ticket} గుర్తుచేస్తున్నాం: మీ సిమ్యులేటెడ్ {resource} స్లాట్ {time} కు ఉంది.",
    warrantyDueDraft: "{ticket} వారంటీ తనిఖీ: కవరేజ్ {time} నాడు ముగుస్తుంది. డయాగ్నొస్టిక్ లేదా స్లాట్ బుక్ చేయండి.",
    refundCheckDraft: "{ticket} రిఫండ్ ఫాలో-అప్: స్టోర్ రిఫండ్ {ref} 48గం క్రితం సెటిల్ అయింది. డబ్బు అందిందా?",
    conversationEndedDraft: "{ticket} ఫాలో-అప్: సమస్య పరిష్కారమైందో లేదో లేదా ఇంకేం ఉందో తెలియజేయండి.",
    callEndedDraft: "{ticket} కాల్ సారాంశం: పరిష్కారం కాకముందే కాల్ ముగిసింది. ఇక్కడ సమాధానం ఇవ్వండి.",
    anniversaryDraft: "{customer} కు సింథటిక్ మైలురాయి శుభాకాంక్షలు. సహాయం కోసం రిప్లై ఇవ్వండి."
  }
};

function interpolate(template, vars) {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) =>
    Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : ""
  );
}

/**
 * Render one localized message from a template key and trusted server variables.
 * @param {'en'|'hi'|'te'} lang
 * @param {keyof typeof TEMPLATES['en']} key
 * @param {Record<string, unknown>} [vars]
 * @returns {string}
 */
export function renderSegment(lang, key, vars = {}) {
  const dict = TEMPLATES[lang] ?? TEMPLATES.en;
  const tpl = dict[key] ?? TEMPLATES.en[key];
  return interpolate(tpl, vars);
}

/**
 * Assemble complete customer-facing reply from header and ordered body template segments.
 * @param {object} spec
 * @param {'en'|'hi'|'te'} spec.lang
 * @param {string} spec.ticket
 * @param {number|null} spec.due
 * @param {boolean} [spec.omitDue]
 * @param {Array<{ key: keyof typeof TEMPLATES['en'], vars?: Record<string, unknown> }>} spec.segments
 * @returns {string}
 */
export function renderReply({ lang, ticket, due, omitDue = false, segments }) {
  const parts = [];
  if (!omitDue && typeof due === "number") {
    parts.push(renderSegment(lang, "header", { ticket, time: formatIST(due) }));
  } else {
    parts.push(renderSegment(lang, "headerNoDue", { ticket }));
  }
  for (const seg of segments) {
    parts.push(renderSegment(lang, seg.key, seg.vars ?? {}));
  }
  return parts.join(" ");
}
