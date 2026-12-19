// Offline RAG demonstrator calling shared pure index & cache modules. Pass generic public questions only.
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";

const DEMO_FACTS = [
  {
    id: "parking",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    aliases: ["parking", "park", "car park", "पार्किंग", "పార్కింగ్"],
    answer: "Visitor parking is at Gate B. Availability is unconfirmed."
  },
  {
    id: "access",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    aliases: ["step free", "wheelchair", "entrance", "प्रवेश", "ప్రవేశం"],
    answer: "Use Gate A for step-free entry. Reception is at counter 1."
  },
  {
    id: "lab",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    aliases: ["lab hours", "collection hours", "lab timings"],
    answer: "Routine collection runs Monday through Saturday, 08:00–12:00 IST."
  },
  {
    id: "consult",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    aliases: ["consultation hours", "doctor timings", "consult hours"],
    answer: "Consultations run Monday through Saturday, 09:00–13:00 and 14:00–17:00 IST."
  },
  {
    id: "location",
    revision: 1,
    approved: true,
    effectiveFrom: "2026-01-01T00:00:00Z",
    effectiveUntil: "2028-12-31T23:59:59Z",
    locale: "en",
    aliases: ["address", "hospital location"],
    answer: "Sahyog Community Hospital, 12 Example Avenue, Demo Nagar, Hyderabad is a fictional site."
  }
];

const index = createPublicRagIndex(DEMO_FACTS);
const cache = createPublicCache({ maxEntries: 128, ttlMs: 300000 });

for (const question of process.argv.slice(2)) {
  const res = index.query(question, { locale: "en", now: Date.now(), cache });
  const reply = res.status === "AMBIGUOUS"
    ? "Which topic should we cover first?"
    : res.status === "MISS"
      ? "I don't have a verified answer for that."
      : res.reply;
  console.log(JSON.stringify({ source: res.source, cache: res.cache, reply }));
}
