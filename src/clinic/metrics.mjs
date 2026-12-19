const BUCKET_LIMITS_MS = [50, 100, 250, 500, 1000];
const DAY_MS = 86400000;
const SEVEN_DAYS_MS = 7 * DAY_MS;
const MIN_MS = 60000;

export function getLatencyBucketLabel(elapsedMs) {
  const n = Math.max(0, Number(elapsedMs) || 0);
  for (const limit of BUCKET_LIMITS_MS) {
    if (n <= limit) return `le_${limit}`;
  }
  return "gt_1000";
}

function ratioDisplay(numerator, denominator) {
  if (!denominator) return "No samples";
  return Number((numerator / denominator).toFixed(4));
}

function computeP95Bucket(countsByBucket) {
  const order = ["le_50", "le_100", "le_250", "le_500", "le_1000", "gt_1000"];
  const total = order.reduce((acc, k) => acc + (countsByBucket[k] || 0), 0);
  if (total === 0) return "No samples";
  const target = Math.ceil(total * 0.95);
  let cum = 0;
  for (const b of order) {
    cum += countsByBucket[b] || 0;
    if (cum >= target) return b;
  }
  return "gt_1000";
}

/**
 * Buffered Clinic observability tracker writing bounded SQLite metrics & redacted failure traces.
 */
export class ClinicMetrics {
  constructor() {
    this.unauthRejectBuffer = new Map();
  }

  /**
   * Buffer unauthenticated rejects in memory (max 500 distinct keys) to avoid DB write amplification.
   */
  recordUnauthReject(reason, now = Date.now()) {
    const bucketMin = Math.floor(now / MIN_MS);
    const key = `${bucketMin}|reject|${String(reason || "UNKNOWN")}`;
    this.unauthRejectBuffer.set(key, (this.unauthRejectBuffer.get(key) || 0) + 1);
    if (this.unauthRejectBuffer.size > 500) {
      const firstKey = this.unauthRejectBuffer.keys().next().value;
      if (firstKey !== undefined) this.unauthRejectBuffer.delete(firstKey);
    }
  }

  _incrSqlMetric(sql, bucketMin, metric, label = "", delta = 1) {
    sql.exec(
      `INSERT INTO clinic_metric (bucket_min, metric, label, count)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(bucket_min, metric, label) DO UPDATE SET count = count + excluded.count`,
      bucketMin,
      metric,
      label,
      delta
    );
  }

  flushUnauthRejects(sql) {
    if (this.unauthRejectBuffer.size === 0) return;
    for (const [k, delta] of this.unauthRejectBuffer.entries()) {
      const [minStr, metric, label] = k.split("|");
      this._incrSqlMetric(sql, Number(minStr), metric, label, delta);
    }
    this.unauthRejectBuffer.clear();
  }

  /**
   * Record one terminal request outcome & latency bucket.
   * Failure-safe: telemetry errors never abort or retry a caller booking.
   */
  recordOutcome(sql, { traceId, stage = "router", outcomeMetric, label = "", elapsedMs = 0, isFailure = false, reason = "", now = Date.now(), extraMetrics = [] }) {
    try {
      const bucketMin = Math.floor(now / MIN_MS);
      const latBucket = getLatencyBucketLabel(elapsedMs);
      this.flushUnauthRejects(sql);

      if (outcomeMetric) {
        this._incrSqlMetric(sql, bucketMin, outcomeMetric, label, 1);
      }
      this._incrSqlMetric(sql, bucketMin, "latency_worker", latBucket, 1);
      for (const item of extraMetrics) {
        if (item?.metric) {
          this._incrSqlMetric(sql, bucketMin, item.metric, String(item.label ?? ""), item.delta ?? 1);
        }
      }

      if (isFailure && traceId) {
        sql.exec(
          `INSERT OR REPLACE INTO clinic_trace (trace_id, minute_bucket, stage, reason, latency_bucket, at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          String(traceId),
          bucketMin,
          String(stage).slice(0, 32),
          String(reason || "UNKNOWN").slice(0, 64),
          latBucket,
          now
        );
        // Keep bounded latest 100 failures for at most 24h
        sql.exec("DELETE FROM clinic_trace WHERE at < ?", now - DAY_MS);
        sql.exec(
          `DELETE FROM clinic_trace WHERE trace_id NOT IN (
             SELECT trace_id FROM clinic_trace ORDER BY at DESC LIMIT 100
           )`
        );
      }
    } catch {
      // Telemetry failures never disrupt or retry core operations
    }
  }

  purgeOldMetrics(sql, now = Date.now()) {
    const cutoffMin = Math.floor((now - SEVEN_DAYS_MS) / MIN_MS);
    sql.exec("DELETE FROM clinic_metric WHERE bucket_min < ?", cutoffMin);
    sql.exec("DELETE FROM clinic_trace WHERE at < ?", now - DAY_MS);
  }

  /**
   * Build Supervisor Diagnostics payload over a sliding window (default 15 minutes).
   */
  getSummary(sql, { windowMinutes = 15, now = Date.now(), publicCacheStats = null } = {}) {
    this.flushUnauthRejects(sql);
    const minBucket = Math.floor((now - windowMinutes * MIN_MS) / MIN_MS);
    const rows = sql
      .exec("SELECT metric, label, SUM(count) AS total FROM clinic_metric WHERE bucket_min >= ? GROUP BY metric, label", minBucket)
      .toArray();

    const byMetric = Object.create(null);
    const latency = {};
    for (const r of rows) {
      if (!byMetric[r.metric]) byMetric[r.metric] = Object.create(null);
      byMetric[r.metric][r.label] = Number(r.total);
      if (r.metric === "latency_worker") latency[r.label] = Number(r.total);
    }

    const sumMetric = (m) => Object.values(byMetric[m] || {}).reduce((a, b) => a + b, 0);
    const turns = sumMetric("turn");
    const rejects = sumMetric("reject");
    const http5xx = sumMetric("http_5xx");
    const cacheHits = sumMetric("cache_hit");
    const cacheMisses = sumMetric("cache_miss");
    const ragMatches = sumMetric("rag_hit");
    const ragEligible = ragMatches + sumMetric("rag_miss") + sumMetric("rag_ambiguous");
    const outputBlocks = sumMetric("output_block");
    const writesConfirmed = sumMetric("confirmed_write");
    const workOpened = sumMetric("work_opened");
    const manualLock = sumMetric("manual_lock");
    const silent = sumMetric("silent");

    const tickRow = sql.exec("SELECT value FROM clinic_meta WHERE key = 'last_tick'").toArray()[0] ?? null;
    const lastTick = tickRow ? Number(tickRow.value) : null;
    const metricsStale = lastTick === null || (now - lastTick > 5 * MIN_MS);

    let overdueWork = 0;
    try {
      overdueWork = sql
        .exec("SELECT COUNT(*) AS n FROM clinic_work WHERE state IN ('OPEN','IN_PROGRESS','REOPENED') AND due_at <= ?", now)
        .one().n;
    } catch {
      overdueWork = 0;
    }

    const recentFailures = sql
      .exec("SELECT trace_id, minute_bucket, stage, reason, latency_bucket, at FROM clinic_trace ORDER BY at DESC LIMIT 100")
      .toArray();

    return {
      ok: true,
      windowMinutes,
      now,
      lastTick,
      staleAfter5m: metricsStale,
      overdueWork,
      counts: {
        turns,
        rejects,
        http5xx,
        writesConfirmed,
        workOpened,
        manualLock,
        silent,
        outputBlocks,
        ragMatches,
        ragEligible,
        cacheHits,
        cacheMisses
      },
      ratios: {
        cacheHitRate: ratioDisplay(cacheHits, cacheHits + cacheMisses),
        retrievalMatchRate: ratioDisplay(ragMatches, ragEligible),
        error5xxRate: ratioDisplay(http5xx, turns + rejects + http5xx)
      },
      workerLatency: {
        p95Bucket: computeP95Bucket(latency),
        buckets: latency
      },
      publicCache: publicCacheStats,
      rejectsByReason: byMetric.reject || {},
      recentFailures
    };
  }
}
