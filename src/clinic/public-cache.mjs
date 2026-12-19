/**
 * Bounded LRU public-fragment cache (max 128 entries, 300s fixed TTL, zero query hashing).
 */
export function createPublicCache({ maxEntries = 128, ttlMs = 300000 } = {}) {
  const store = new Map();
  let hits = 0;
  let misses = 0;
  let bypasses = 0;
  let evictions = 0;
  let rejections = 0;

  return {
    get(key, now = Date.now()) {
      const entry = store.get(key);
      if (!entry) {
        misses += 1;
        return null;
      }
      if (now >= entry.expires) {
        store.delete(key);
        misses += 1;
        return null;
      }
      // LRU refresh on hit WITHOUT extending TTL expiry
      store.delete(key);
      store.set(key, entry);
      hits += 1;
      return entry;
    },

    put(key, value, now = Date.now()) {
      if (store.has(key)) {
        store.delete(key);
      } else if (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) {
          store.delete(oldestKey);
          evictions += 1;
        }
      }
      store.set(key, {
        ...value,
        expires: now + ttlMs
      });
    },

    recordBypass() {
      bypasses += 1;
    },

    recordRejection() {
      rejections += 1;
    },

    clear() {
      store.clear();
    },

    size() {
      return store.size;
    },

    stats() {
      return {
        entries: store.size,
        maxEntries,
        ttlMs,
        hits,
        misses,
        bypasses,
        evictions,
        rejections
      };
    }
  };
}
