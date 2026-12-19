export const CLINIC_ID = "sahyog";
export const PUBLIC_TEMPLATE_VERSION = "v1";

const ALLOWED_FACT_KEYS = new Set([
  "id",
  "revision",
  "approved",
  "effectiveFrom",
  "effectiveUntil",
  "locale",
  "serviceHint",
  "aliases",
  "answer"
]);

const FORBIDDEN_MARKUP_RE = /<\/?[a-z][\s\S]*?>|javascript:|Bearer\s+\S+|CLINIC_[A-Z_]+|\b\d{10,15}\b/i;

/**
 * Reviewed fictional Sahyog Community Hospital public knowledge records.
 * Source-controlled only; zero internal notes, staff data, or patient records.
 */
export const SAHYOG_PUBLIC_FACTS = Object.freeze([
  // --- site ---
  {
    id: "site",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    aliases: ["address", "hospital address", "hospital location", "clinic address", "clinic location", "where is clinic", "where is hospital", "location"],
    answer: "Sahyog Demo Clinic is at Sahyog Community Hospital, 12 Example Avenue, Demo Nagar, Hyderabad (fictional site; no live map or telephone)."
  },
  {
    id: "site",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "hi",
    aliases: ["पता", "अस्पताल का पता", "क्लिनिक का पता", "hospital address", "address", "location", "kahan hai"],
    answer: "सहयोग डेमो क्लिनिक, सहयोग कम्युनिटी हॉस्पिटल, 12 एग्ज़ाम्पल एवेन्यू, डेमो नगर, हैदराबाद में है (काल्पनिक स्थान; कोई लाइव मैप या फ़ोन नंबर नहीं है)।"
  },
  {
    id: "site",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "te",
    aliases: ["చిరునామా", "ఆసుపత్రి చిరునామా", "క్లినిక్ ఎక్కడ", "hospital address", "address", "location"],
    answer: "సహయోగ్ డెమో క్లినిక్, సహయోగ్ కమ్యూనిటీ హాస్పిటల్, 12 ఎగ్జాంపుల్ అవెన్యూ, డెమో నగర్, హైదరాబాద్‌లో ఉంది (కల్పిత చిరునామా)."
  },

  // --- directions / access / entry ---
  {
    id: "access",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    aliases: ["step free", "step-free", "wheelchair", "wheelchair entrance", "entrance", "gate a", "directions", "reach counter", "how to get inside", "lift", "room 1", "reception counter"],
    answer: "Arrive via step-free Gate A to ground floor Reception Counter 1. The collection desk is beside reception and Consultation Room 1 is past the lift."
  },
  {
    id: "access",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "hi",
    aliases: ["प्रवेश", "व्हीलचेयर", "गेट ए", "दिशा", "अंदर कैसे", "लिफ्ट", "wheelchair", "gate a", "directions", "entrance"],
    answer: "स्टेप-फ़्री प्रवेश के लिए गेट A का उपयोग करें। भूतल रिसेप्शन काउंटर 1 पर जाएं; सैंपल डेस्क पास में है और कंसल्टेशन रूम 1 लिफ्ट के आगे है।"
  },
  {
    id: "access",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "te",
    aliases: ["ప్రవేశం", "వీల్‌చైర్", "గేట్ ఎ", "దారి", "లిఫ్ట్", "wheelchair", "gate a", "directions", "entrance"],
    answer: "స్టెప్-ఫ్రీ ప్రవేశం కోసం గేట్ A ఉపయోగించండి. గ్రౌండ్ ఫ్లోర్ రిసెప్షన్ కౌంటర్ 1 వద్దకు వెళ్ళండి; కలెక్షన్ డెస్క్ పక్కనే ఉంటుంది మరియు కన్సల్టేషన్ రూమ్ 1 లిఫ్ట్ దాటాక ఉంది."
  },

  // --- parking ---
  {
    id: "parking",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    aliases: ["parking", "park", "car park", "vehicle parking", "two wheeler parking", "bike parking", "where to park", "gate b"],
    answer: "Visitor parking is at Gate B. Availability is unconfirmed, and reception can review accessibility requests."
  },
  {
    id: "parking",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "hi",
    aliases: ["पार्किंग", "गाड़ी पार्किंग", "पार्क", "गेट बी", "parking", "park", "gate b"],
    answer: "आगंतुक पार्किंग गेट B पर है। उपलब्धता सुनिश्चित नहीं है; एक्सेसिबिलिटी सहायता के लिए रिसेप्शन समीक्षा कर सकता है।"
  },
  {
    id: "parking",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "te",
    aliases: ["పార్కింగ్", "గేట్ బి", "వాహన పార్కింగ్", "parking", "park", "gate b"],
    answer: "సందర్శకుల పార్కింగ్ గేట్ B వద్ద ఉంది. ఖాళీ స్థలం నిర్ధారించబడలేదు; యాక్సెసిబిలిటీ అవసరాలను రిసెప్షన్ పరిశీలించగలదు."
  },

  // --- consult timings ---
  {
    id: "consult",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    serviceHint: "CONSULT",
    aliases: ["consultation hours", "consultation times", "consult hours", "consult timings", "doctor timings", "doctor hours", "opd hours", "opd timings", "clinic timings", "hospital timings", "opening hours", "sunday open"],
    answer: "Consultations run Monday through Saturday, 09:00–13:00 and 14:00–17:00 IST (closed Sunday and 13:00–14:00 lunch)."
  },
  {
    id: "consult",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "hi",
    serviceHint: "CONSULT",
    aliases: ["परामर्श समय", "डॉक्टर का समय", "क्लिनिक समय", "अस्पताल का समय", "ओपीडी समय", "hospital timings", "consultation hours", "doctor timings"],
    answer: "परामर्श सोमवार से शनिवार 09:00–13:00 और 14:00–17:00 IST तक उपलब्ध है (रविवार और दोपहर 13:00–14:00 बंद)।"
  },
  {
    id: "consult",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "te",
    serviceHint: "CONSULT",
    aliases: ["కన్సల్టేషన్ సమయాలు", "డాక్టర్ సమయం", "క్లినిక్ సమయం", "ఆసుపత్రి సమయాలు", "hospital timings", "consultation hours"],
    answer: "కన్సల్టేషన్ సోమవారం నుండి శనివారం వరకు 09:00–13:00 మరియు 14:00–17:00 IST మధ్య ఉంటుంది (ఆదివారం మరియు మధ్యాహ్నం 13:00–14:00 మూసివేయబడుతుంది)."
  },

  // --- lab timings ---
  {
    id: "lab",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    serviceHint: "TEST",
    aliases: ["lab hours", "lab timings", "collection hours", "collection timings", "test hours", "test timings", "blood test hours", "sample collection times"],
    answer: "Routine test collection runs Monday through Saturday, 08:00–12:00 IST (closed Sunday)."
  },
  {
    id: "lab",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "hi",
    serviceHint: "TEST",
    aliases: ["लैब समय", "जांच का समय", "टेस्ट का समय", "सैंपल कलेक्शन", "lab hours", "test timings", "collection hours"],
    answer: "नियमित जांच संग्रह सोमवार से शनिवार 08:00–12:00 IST तक चलता है (रविवार बंद)।"
  },
  {
    id: "lab",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "te",
    serviceHint: "TEST",
    aliases: ["ల్యాబ్ సమయాలు", "టెస్ట్ సమయం", "శాంపిల్ కలెక్షన్", "lab hours", "test timings", "collection hours"],
    answer: "టెస్ట్ శాంపిల్ సేకరణ సోమవారం నుండి శనివారం వరకు 08:00–12:00 IST మధ్య జరుగుతుంది (ఆదివారం సెలవు)."
  },

  // --- fees policy ---
  {
    id: "fees",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    aliases: ["fees", "fee", "price", "cost", "charges", "payment", "pay online", "card accepted"],
    answer: "No payments are processed in this demo, and there are no price or turnaround guarantees. Please contact reception for fee details."
  },
  {
    id: "fees",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "hi",
    aliases: ["फीस", "शुल्क", "कीमत", "भुगतान", "पैसा", "fees", "cost", "price"],
    answer: "इस डेमो में कोई भुगतान नहीं लिया जाता है और शुल्क या समय की गारंटी नहीं है। शुल्क जानकारी के लिए रिसेप्शन से संपर्क करें।"
  },
  {
    id: "fees",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "te",
    aliases: ["ఫీజు", "ధర", "డబ్బులు", "చెల్లింపు", "fees", "cost", "price"],
    answer: "ఈ డెమోలో చెల్లింపులు తీసుకోబడవు మరియు ధర హామీలు లేవు. ఫీజు వివరాల కోసం రిసెప్షన్‌ను సంప్రదించండి."
  },

  // --- reports policy ---
  {
    id: "reports",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    aliases: ["report policy", "get report", "report pickup", "test report", "when will report be ready", "report turnaround"],
    answer: "Only clinic staff verify report readiness, and report contents are never shown in chat. No turnaround time is guaranteed; bring your booking reference to reception."
  },
  {
    id: "reports",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "hi",
    aliases: ["रिपोर्ट", "रिपोर्ट कब मिलेगी", "जांच रिपोर्ट", "report policy", "test report"],
    answer: "रिपोर्ट की तैयारी केवल स्टाफ सत्यापित करता है और रिपोर्ट सामग्री चैट में नहीं दिखाई जाती। कृपया अपना संदर्भ लेकर रिसेप्शन से संपर्क करें।"
  },
  {
    id: "reports",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "te",
    aliases: ["రిపోర్ట్", "రిపోర్ట్ ఎప్పుడు వస్తుంది", "టెస్ట్ రిపోర్ట్", "report policy", "test report"],
    answer: "రిపోర్ట్ సిద్ధంగా ఉందని సిబ్బంది మాత్రమే ధృవీకరిస్తారు మరియు చాట్‌లో వివరాలు చూపబడవు. దయచేసి మీ రిఫరెన్స్‌తో రిసెప్షన్‌ను సంప్రదించండి."
  },

  // --- arrival_consult ---
  {
    id: "arrival_consult",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    serviceHint: "CONSULT",
    aliases: ["what to bring for consult", "consult preparation", "consultation preparation", "arrival note consult", "prepare for doctor"],
    answer: "For a consultation, please arrive 10 minutes early at Reception Counter 1 and bring your booking reference."
  },
  {
    id: "arrival_consult",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "hi",
    serviceHint: "CONSULT",
    aliases: ["परामर्श के लिए क्या लाएं", "परामर्श तैयारी", "consult preparation"],
    answer: "परामर्श के लिए कृपया 10 मिनट पहले रिसेप्शन काउंटर 1 पर आएं और अपना बुकिंग संदर्भ साथ लाएं।"
  },
  {
    id: "arrival_consult",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "te",
    serviceHint: "CONSULT",
    aliases: ["కన్సల్టేషన్ కు ఏమి తీసుకురావాలి", "కన్సల్టేషన్ సూచన", "consult preparation"],
    answer: "కన్సల్టేషన్ కోసం 10 నిమిషాలు ముందుగా రిసెప్షన్ కౌంటర్ 1 వద్దకు మీ బుకింగ్ రిఫరెన్స్‌తో రండి."
  },

  // --- arrival_test ---
  {
    id: "arrival_test",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    serviceHint: "TEST",
    aliases: ["what to bring for test", "test preparation", "lab preparation", "fasting", "special prep", "arrival note test", "before blood test"],
    answer: "For test collection, bring your booking reference and existing test request to the collection desk beside reception. Ask reception for test-specific preparation."
  },
  {
    id: "arrival_test",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "hi",
    serviceHint: "TEST",
    aliases: ["जांच की तैयारी", "टेस्ट के लिए क्या लाएं", "खाली पेट", "test preparation", "fasting"],
    answer: "जांच संग्रह के लिए बुकिंग संदर्भ और मौजूदा जांच अनुरोध साथ लाएं। किसी विशेष तैयारी के बारे में रिसेप्शन से पूछें।"
  },
  {
    id: "arrival_test",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "te",
    serviceHint: "TEST",
    aliases: ["టెస్ట్ కోసం ఏమి తీసుకురావాలి", "టెస్ట్ తయారీ", "ఉపవాసం", "test preparation", "fasting"],
    answer: "టెస్ట్ కలెక్షన్ కోసం మీ బుకింగ్ రిఫరెన్స్ మరియు టెస్ట్ రిక్వెస్ట్ తీసుకురండి. ప్రత్యేక సూచనల కోసం రిసెప్షన్‌ను అడగండి."
  }
]);

// Synchronous FNV/SHA-free deterministic canonical build digest? We can use the sync SHA-256 or async Web Crypto cleanly,
// and compute an exact synchronous SHA-256 digest at module load time!
const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);
const H256 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

function sha256HexSync(str) {
  const data = new TextEncoder().encode(str);
  const paddedLen = ((data.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(data, 0);
  buf[data.length] = 0x80;
  const v = new DataView(buf.buffer);
  const bitLen = data.length * 8;
  v.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  v.setUint32(paddedLen - 4, bitLen >>> 0, false);
  const hash = new Uint32Array(H256);
  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = v.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K256[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0; hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0; hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0; hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0; hash[7] = (hash[7] + h) >>> 0;
  }
  return Array.from(hash, (x) => x.toString(16).padStart(8, "0")).join("");
}

/**
 * Validate every public fact record and return a canonical SHA-256 corpus digest.
 * Fails closed on duplicate (id, locale), missing copy, unapproved record, invalid dates, unknown keys, or markup/secrets.
 */
export function validatePublicFactsCorpus(records = SAHYOG_PUBLIC_FACTS) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("Public facts corpus is empty or invalid");
  }
  const seen = new Set();
  const canonical = [];

  for (const rec of records) {
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
      throw new Error("Invalid public fact entry");
    }
    for (const k of Object.keys(rec)) {
      if (!ALLOWED_FACT_KEYS.has(k)) {
        throw new Error(`Unsupported public fact field '${k}'`);
      }
    }
    const id = String(rec.id ?? "").trim();
    const locale = String(rec.locale ?? "").trim().toLowerCase();
    const answer = String(rec.answer ?? "").trim();
    if (!id || !["en", "hi", "te"].includes(locale) || !answer) {
      throw new Error(`Missing id/locale/answer on public fact '${id || "unknown"}'`);
    }
    if (rec.approved !== true) {
      throw new Error(`Public fact '${id}:${locale}' is not approved`);
    }
    if (!Number.isInteger(rec.revision) || rec.revision < 1) {
      throw new Error(`Invalid revision on public fact '${id}:${locale}'`);
    }
    const fromMs = Date.parse(rec.effectiveFrom);
    const untilMs = Date.parse(rec.effectiveUntil);
    if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs) || untilMs <= fromMs) {
      throw new Error(`Invalid effective date window on public fact '${id}:${locale}'`);
    }
    if (FORBIDDEN_MARKUP_RE.test(answer)) {
      throw new Error(`Unsafe markup or secret pattern in public fact '${id}:${locale}'`);
    }
    if (!Array.isArray(rec.aliases) || rec.aliases.length === 0) {
      throw new Error(`Missing aliases on public fact '${id}:${locale}'`);
    }
    for (const a of rec.aliases) {
      if (typeof a !== "string" || !a.trim() || FORBIDDEN_MARKUP_RE.test(a)) {
        throw new Error(`Invalid alias in public fact '${id}:${locale}'`);
      }
    }
    const dedupe = `${id}:${locale}`;
    if (seen.has(dedupe)) {
      throw new Error(`Duplicate public fact '${dedupe}'`);
    }
    seen.add(dedupe);
    canonical.push({
      id,
      revision: rec.revision,
      approved: rec.approved,
      effectiveFrom: rec.effectiveFrom,
      effectiveUntil: rec.effectiveUntil,
      locale,
      serviceHint: rec.serviceHint || null,
      aliases: [...rec.aliases].sort(),
      answer
    });
  }

  canonical.sort((a, b) => `${a.id}:${a.locale}`.localeCompare(`${b.id}:${b.locale}`));
  return {
    digest: sha256HexSync(JSON.stringify(canonical)),
    records: canonical
  };
}

export const VALIDATED_SAHYOG_CORPUS = validatePublicFactsCorpus(SAHYOG_PUBLIC_FACTS);
export const PUBLIC_CORPUS_DIGEST = VALIDATED_SAHYOG_CORPUS.digest;
