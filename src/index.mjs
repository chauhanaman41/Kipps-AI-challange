import { DurableObject } from "cloudflare:workers";
import { handleRequest } from "./router.mjs";
import { StoreCore } from "./store.mjs";

/**
 * Single-writer SQLite-backed Durable Object for Northstar Electronics ResolveIQ demo store.
 */
export class Store extends DurableObject {
  #core;

  constructor(ctx, env) {
    super(ctx, env);
    const sqlDriver = {
      exec: (query, ...params) => ctx.storage.sql.exec(query, ...params),
      transactionSync: (fn) => ctx.storage.transactionSync(fn)
    };
    this.#core = new StoreCore(sqlDriver);
  }

  getHealth() { return this.#core.getHealth(); }
  issuePass(customer) { return this.#core.issuePass(customer); }
  setMode(mode) { return this.#core.setMode(mode); }
  tick() { return this.#core.tick(); }
  getQueue(opts) { return this.#core.getQueue(opts); }
  getCasePacket(ticketId) { return this.#core.getCasePacket(ticketId); }
  executeOperatorCommand(ticketId, cmd) { return this.#core.executeOperatorCommand(ticketId, cmd); }
  processTurn(input, opts) { return this.#core.processTurn(input, opts); }
  startJourney(input, opts) { return this.#core.startJourney(input, opts); }
  stepJourney(opts) { return this.#core.stepJourney(opts); }
  issueChannelLink(opts) { return this.#core.issueChannelLink(opts); }
  redeemChannelLink(opts) { return this.#core.redeemChannelLink(opts); }
  processChannelTurn(input, opts) { return this.#core.processChannelTurn(input, opts); }
  getVoiceContext(opts) { return this.#core.getVoiceContext(opts); }
  runMcpTool(toolName, args) { return this.#core.runMcpTool(toolName, args); }
  attachEvidence(opts) { return this.#core.attachEvidence(opts); }
  manageBooking(opts) { return this.#core.manageBooking(opts); }
  setPermission(opts) { return this.#core.setPermission(opts); }
  injectLocalEvent(opts) { return this.#core.injectLocalEvent(opts); }
  recordLocalDispatch(opts) { return this.#core.recordLocalDispatch(opts); }
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },

  async scheduled(_controller, env) {
    await env.STORE.getByName("northstar-v1").tick();
  }
};
