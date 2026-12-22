import { DurableObject } from "cloudflare:workers";
import { ClinicMetrics } from "./metrics.mjs";
import { createPublicCache } from "./public-cache.mjs";
import { createPublicRagIndex } from "./rag.mjs";
import { createClinicHandler } from "./router.mjs";
import { ClinicStoreCore } from "./store.mjs";
import { loadIntegrationConfig } from "./integrations/config.mjs";
import { createKippsContactsClient } from "./integrations/contacts.mjs";
import { createKippsCampaignClient } from "./integrations/campaign.mjs";
import { drainIntegrationJobs } from "./integrations/dispatcher.mjs";

function getSecretsFromEnv(env) {
  return {
    signingSecret: env.CLINIC_SIGNING_SECRET || "",
    receptionKey: env.CLINIC_RECEPTION_KEY || "",
    supervisorKey: env.CLINIC_SUPERVISOR_KEY || "",
    webhookSecret: env.CLINIC_WEBHOOK_SECRET || "",
    identitySecret: env.CLINIC_IDENTITY_SECRET || "",
    kippsDeveloperKey: env.KIPPS_DEVELOPER_KEY || "",
    kippsTriggerUrl: env.KIPPS_TRIGGER_URL || "",
    clinicTestRecipient: env.CLINIC_TEST_RECIPIENT || ""
  };
}

function getIntegrationFlagsFromEnv(env) {
  const out = {};
  for (const k of [
    "CONTACT_SYNC",
    "FOLLOWUP_SEND",
    "DEMO_ACCELERATED",
    "LIVE_UNTIL_UTC",
    "MAX_LIVE_SENDS",
    "KIPPS_ORG_ID",
    "KIPPS_AGENT_ID",
    "KIPPS_TEMPLATE_ID",
    "KIPPS_TEMPLATE_LANG",
    "KIPPS_TRIGGER_PHONE_FIELD"
  ]) {
    if (env[k] !== undefined) out[k] = env[k];
  }
  return out;
}

/**
 * Isolated Durable Object for Sahyog Demo Clinic state, bounded public cache, metrics, and alarms.
 * Never resets or renames binding/class.
 */
export class ClinicStore extends DurableObject {
  /**
   * @param {DurableObjectState} ctx
   * @param {Record<string, any>} env
   */
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    // Construct shared public cache, RAG index, and metrics ONCE outside fetch/_getStore
    this.publicCache = createPublicCache({ maxEntries: 128, ttlMs: 300000 });
    this.metrics = new ClinicMetrics();
    this.ragIndex = createPublicRagIndex();
  }

  _getStore() {
    const secrets = getSecretsFromEnv(this.env);
    const sqlAdapter = {
      exec: (query, ...args) => this.ctx.storage.sql.exec(query, ...args),
      transactionSync: (fn) => this.ctx.storage.transactionSync(fn)
    };
    return new ClinicStoreCore({
      sql: sqlAdapter,
      secret: secrets.signingSecret
    });
  }

  async _ensureAlarm() {
    const current = await this.ctx.storage.getAlarm();
    if (!current) {
      await this.ctx.storage.setAlarm(Date.now() + 60000);
    }
  }

  /**
   * RPC invoked by the 2-minute cron trigger and Durable Object alarms.
   */
  async runTick() {
    const secrets = getSecretsFromEnv(this.env);
    if (!secrets.signingSecret || secrets.signingSecret.length < 16) {
      return { ok: false, error: "CLINIC_NOT_CONFIGURED" };
    }
    try {
      const store = this._getStore();
      const intCfg = loadIntegrationConfig(getIntegrationFlagsFromEnv(this.env), secrets);
      const res = store.tick(Date.now(), { metrics: this.metrics, demoAccelerated: intCfg.demoAccelerated });
      if (intCfg.contactSyncEnabled || intCfg.followupSendEnabled) {
        const provider = {
          simulated: false,
          contacts: createKippsContactsClient({ apiKey: secrets.kippsDeveloperKey, orgId: intCfg.orgId }),
          campaign: createKippsCampaignClient({
            triggerUrl: secrets.kippsTriggerUrl,
            apiKey: secrets.kippsDeveloperKey,
            orgId: intCfg.orgId,
            phoneField: intCfg.triggerPhoneField
          })
        };
        await drainIntegrationJobs(store.sql, {
          config: intCfg,
          provider,
          recipientPhone: secrets.clinicTestRecipient,
          identitySecret: secrets.identitySecret,
          tenant: this.env.CLINIC_TENANT_ID || "sahyog-demo",
          numberId: this.env.CLINIC_NUMBER_ID || "wa-num-1",
          now: Date.now(),
          simulated: false
        });
      }
      await this._ensureAlarm();
      return { ok: true, ...res };
    } catch {
      return { ok: false, error: "TICK_FAILED" };
    }
  }

  async alarm() {
    try {
      await this.runTick();
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + 60000);
    }
  }

  /**
   * Handle API traffic forwarded from the Clinic Worker entrypoint.
   * @param {Request} request
   */
  async fetch(request) {
    const secrets = getSecretsFromEnv(this.env);
    const allowedHosts = this.env.CLINIC_ALLOWED_HOSTS
      ? String(this.env.CLINIC_ALLOWED_HOSTS).split(",").map((h) => h.trim()).filter(Boolean)
      : ["resolveiq-sahyog-clinic.chauhanaman41.workers.dev"];

    const intCfg = loadIntegrationConfig(getIntegrationFlagsFromEnv(this.env), secrets);
    const integrationProvider = (intCfg.contactSyncEnabled || intCfg.followupSendEnabled)
      ? {
          simulated: false,
          contacts: createKippsContactsClient({ apiKey: secrets.kippsDeveloperKey, orgId: intCfg.orgId }),
          campaign: createKippsCampaignClient({
            triggerUrl: secrets.kippsTriggerUrl,
            apiKey: secrets.kippsDeveloperKey,
            orgId: intCfg.orgId,
            phoneField: intCfg.triggerPhoneField
          })
        }
      : null;

    const handler = createClinicHandler({
      getStore: () => this._getStore(),
      secrets,
      demoMode: false,
      allowedHosts,
      pinnedTenant: this.env.CLINIC_TENANT_ID || "sahyog-demo",
      pinnedNumberId: this.env.CLINIC_NUMBER_ID || "wa-num-1",
      publicCache: this.publicCache,
      ragIndex: this.ragIndex,
      metrics: this.metrics,
      integrationConfig: intCfg,
      integrationProvider,
      integrationSecrets: {
        identitySecret: secrets.identitySecret,
        clinicTestRecipient: secrets.clinicTestRecipient
      }
    });

    const resp = await handler(request);
    if (secrets.signingSecret && secrets.signingSecret.length >= 16) {
      this.ctx.waitUntil(this._ensureAlarm());
    }
    return resp;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Serve static desk UI assets when mounted via Wrangler Assets
    if ((request.method === "GET" || request.method === "HEAD") &&
      (url.pathname === "/" || url.pathname === "/desk.mjs" || url.pathname === "/desk.css") &&
      env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      const headers = new Headers(assetRes.headers);
      headers.set("Cache-Control", "private, no-store");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Referrer-Policy", "no-referrer");
      headers.set("X-Frame-Options", "DENY");
      headers.set(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
      );
      return new Response(assetRes.body, { status: assetRes.status, headers });
    }

    const id = env.CLINIC_STORE.idFromName("sahyog-clinic-v1");
    const stub = env.CLINIC_STORE.get(id);
    return stub.fetch(request);
  },

  async scheduled(_controller, env, ctx) {
    const id = env.CLINIC_STORE.idFromName("sahyog-clinic-v1");
    const stub = env.CLINIC_STORE.get(id);
    ctx.waitUntil(stub.runTick());
  }
};
