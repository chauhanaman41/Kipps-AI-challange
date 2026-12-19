import { CLINIC_ID, PUBLIC_TEMPLATE_VERSION, SAHYOG_PUBLIC_FACTS, validatePublicFactsCorpus } from "./public-facts.mjs";

/**
 * Unicode-aware NFKC whole-token extractor preserving Indic vowel marks.
 */
export function tokenizeClinicWords(text) {
  return String(text ?? "").normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

function hasContiguousPhrase(tokens, phraseTokens) {
  if (phraseTokens.length === 0 || tokens.length < phraseTokens.length) return false;
  for (let i = 0; i <= tokens.length - phraseTokens.length; i += 1) {
    let matched = true;
    for (let j = 0; j < phraseTokens.length; j += 1) {
      if (tokens[i + j] !== phraseTokens[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

const UNSUPPORTED_MODIFIER_RE = /\b(free|fee|cost|price|charge|paid|pay|discount|guaranteed|guarantee|reserved|open now|available right now|empty spot|how much|wait time|phone number|contact number|map link|ambulance|cafeteria|canteen|pharmacy|medicine store|ambulance number|wifi)\b/i;
const UNOFFERED_SERVICE_RE = /\b(?:mri|ct\s*scan|dental|implants?|icu|pharmacy|cafeteria|canteen|valet|wifi|ambulance)\b/i;

/**
 * Build an extractive, deterministic public RAG index over approved hospital facts.
 */
export function createPublicRagIndex(records = SAHYOG_PUBLIC_FACTS, { corrupt = false } = {}) {
  if (corrupt) {
    return {
      corrupt: true,
      digest: "CORRUPT",
      query: () => ({
        status: "FAULT",
        source: null,
        topicId: null,
        revision: 0,
        locale: "en",
        corpusDigest: "CORRUPT",
        cache: "bypass",
        fallbackToReview: true,
        reply: "Public hospital information is temporarily unavailable. I can log a reception request or help with an appointment."
      }),
      getApprovedRecord: () => null
    };
  }

  const validated = validatePublicFactsCorpus(records);
  const byTopicLocale = new Map();
  const docs = [];

  for (const rec of validated.records) {
    byTopicLocale.set(`${rec.id}:${rec.locale}`, rec);
    docs.push({
      ...rec,
      fromMs: Date.parse(rec.effectiveFrom),
      untilMs: Date.parse(rec.effectiveUntil),
      phrases: rec.aliases.map((a) => tokenizeClinicWords(a)).filter((p) => p.length > 0)
    });
  }

  function getApprovedRecord(topicId, locale = "en", now = Date.now()) {
    const rec = byTopicLocale.get(`${topicId}:${locale}`) ?? byTopicLocale.get(`${topicId}:en`) ?? null;
    if (!rec) return null;
    const fromMs = Date.parse(rec.effectiveFrom);
    const untilMs = Date.parse(rec.effectiveUntil);
    if (rec.approved !== true || now < fromMs || now > untilMs) return null;
    return rec;
  }

  /**
   * Match sanitized public question against approved whole-token phrases.
   */
  function query(sanitizedText, { locale = "en", now = Date.now(), cache = null, bypassCache = false, serviceContext = "" } = {}) {
    const tokens = tokenizeClinicWords(sanitizedText);
    const wantedLocale = ["en", "hi", "te"].includes(locale) ? locale : "en";

    if (tokens.length === 0) {
      return {
        status: "MISS",
        source: null,
        topicId: null,
        revision: 0,
        locale: wantedLocale,
        corpusDigest: validated.digest,
        cache: "bypass",
        unsupported: false,
        reply: "I don't have a verified public answer for that. Reception can review this if needed."
      };
    }

    // Match across active documents (all approved effective records at `now`)
    const eligibleDocs = docs.filter((d) => d.approved && now >= d.fromMs && now <= d.untilMs);
    const matchedTopicIds = new Set();
    for (const d of eligibleDocs) {
      if (d.phrases.some((p) => hasContiguousPhrase(tokens, p))) {
        matchedTopicIds.add(d.id);
      }
    }

    // Resolve explicitly mentioned service before generic consult/lab timing ambiguity
    if (matchedTopicIds.has("lab") && matchedTopicIds.has("consult")) {
      const mentionsLab = /\b(lab|test|blood|collection|sample|जांच|टेस्ट|लैब|టెస్ట్|ల్యాబ్)\b/i.test(sanitizedText);
      const mentionsConsult = /\b(consult|consultation|doctor|opd|परामर्श|डॉक्टर|కన్సల్టేషన్|డాక్టర్)\b/i.test(sanitizedText);
      if (mentionsLab && !mentionsConsult) matchedTopicIds.delete("consult");
      else if (mentionsConsult && !mentionsLab) matchedTopicIds.delete("lab");
      else if (serviceContext === "TEST") matchedTopicIds.delete("consult");
      else if (serviceContext === "CONSULT") matchedTopicIds.delete("lab");
    }
    if (matchedTopicIds.has("arrival_consult") && matchedTopicIds.has("consult")) {
      if (/\b(?:hours|timings|timing|open)\b/i.test(sanitizedText) && !/\b(?:bring|prepare|preparation|early|arrival)\b/i.test(sanitizedText)) {
        matchedTopicIds.delete("arrival_consult");
      } else {
        matchedTopicIds.delete("consult");
      }
    }
    if (matchedTopicIds.has("arrival_test") && matchedTopicIds.has("lab")) {
      if (/\b(?:hours|timings|timing|open)\b/i.test(sanitizedText) && !/\b(?:bring|prepare|preparation|fasting|arrival)\b/i.test(sanitizedText)) {
        matchedTopicIds.delete("arrival_test");
      } else {
        matchedTopicIds.delete("lab");
      }
    }
    if (matchedTopicIds.has("fees") && matchedTopicIds.size === 1 && UNOFFERED_SERVICE_RE.test(sanitizedText)) {
      matchedTopicIds.delete("fees");
    }

    if (matchedTopicIds.size > 1) {
      const topicNames = [...matchedTopicIds].sort().join(", ");
      return {
        status: "AMBIGUOUS",
        source: null,
        topicId: null,
        topics: [...matchedTopicIds].sort(),
        revision: 0,
        locale: wantedLocale,
        corpusDigest: validated.digest,
        cache: "bypass",
        unsupported: false,
        reply: `Which topic should we cover first (${topicNames})?`
      };
    }

    if (matchedTopicIds.size === 0) {
      return {
        status: "MISS",
        source: null,
        topicId: null,
        revision: 0,
        locale: wantedLocale,
        corpusDigest: validated.digest,
        cache: "bypass",
        unsupported: true,
        reply: "I don't have a verified answer for that. Reception can review this request."
      };
    }

    const topicId = [...matchedTopicIds][0];
    let doc = byTopicLocale.get(`${topicId}:${wantedLocale}`) ?? null;
    let localeFallback = false;
    if (!doc) {
      doc = byTopicLocale.get(`${topicId}:en`) ?? null;
      localeFallback = true;
    }
    if (!doc || now < Date.parse(doc.effectiveFrom) || now > Date.parse(doc.effectiveUntil)) {
      return {
        status: "MISS",
        source: null,
        topicId: null,
        revision: 0,
        locale: wantedLocale,
        corpusDigest: validated.digest,
        cache: "bypass",
        unsupported: true,
        reply: "That public notice is not currently active. Reception can review this request."
      };
    }

    const modifierMatch = UNSUPPORTED_MODIFIER_RE.test(sanitizedText);
    const hasFeeQuestion = topicId === "parking" && /\b(free|fee|cost|price|charge|pay|discount|how much|guaranteed|available right now|empty)\b/i.test(sanitizedText);

    const effectiveLocale = doc.locale;
    const cacheKey = JSON.stringify([CLINIC_ID, validated.digest, effectiveLocale, topicId, PUBLIC_TEMPLATE_VERSION]);
    let cacheStatus = "bypass";
    let answerText = doc.answer;

    // Cache stores approved public base fragments only (never raw query or unverified modifier answers)
    if (cache && !bypassCache && !hasFeeQuestion && !modifierMatch) {
      const hit = cache.get(cacheKey, now);
      if (hit) {
        const verified =
          hit.corpusDigest === validated.digest &&
          hit.locale === effectiveLocale &&
          hit.topicId === topicId &&
          hit.answer === doc.answer &&
          now >= Date.parse(doc.effectiveFrom) &&
          now <= Date.parse(doc.effectiveUntil);
        if (verified) {
          cacheStatus = "hit";
          answerText = hit.answer;
        } else {
          cache.recordRejection();
          cache.put(cacheKey, { corpusDigest: validated.digest, locale: effectiveLocale, topicId, answer: doc.answer }, now);
          cacheStatus = "miss";
        }
      } else {
        cache.put(cacheKey, { corpusDigest: validated.digest, locale: effectiveLocale, topicId, answer: doc.answer }, now);
        cacheStatus = "miss";
      }
    }

    if (hasFeeQuestion) {
      const note = wantedLocale === "hi"
        ? " पार्किंग शुल्क या उपलब्धता सत्यापित नहीं है; कृपया रिसेप्शन से पूछें।"
        : wantedLocale === "te"
          ? " పార్కింగ్ ఫీజు లేదా ఖాళీ స్థలం ధృవీకరించబడలేదు; రిసెప్షన్‌ను అడగండి."
          : " Parking fees and live space availability are unverified; reception can review this.";
      answerText = `${doc.answer}${note}`;
    } else if (localeFallback && wantedLocale !== "en") {
      answerText = `[${wantedLocale.toUpperCase()} translation unavailable; verified English notice] ${doc.answer}`;
    }

    return {
      status: "HIT",
      source: topicId,
      topicId,
      revision: doc.revision,
      locale: effectiveLocale,
      localeFallback,
      corpusDigest: validated.digest,
      cache: cacheStatus,
      unsupportedModifier: hasFeeQuestion,
      reply: answerText
    };
  }

  return {
    corrupt: false,
    digest: validated.digest,
    records: validated.records,
    getApprovedRecord,
    query
  };
}
