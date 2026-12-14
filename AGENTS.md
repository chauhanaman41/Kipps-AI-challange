# Working on ResolveIQ

Use [README.md](README.md) as the index. Preserve the original proposal as research. When a choice differs from the pitch, follow the numbered guides. The cost limit and human ownership rules apply everywhere.

## Implementation rules

For upgrade work follow [10](docs/10-upgrade.md) through [16](docs/16-release.md) in order. Preserve the v1 routes, fail closed on missing capabilities and run all non-covered features through isolated local fixtures. Only [the public FAQ](docs/northstar-public.md) is prepared for knowledge-base use. Keep paid adapters disabled. Mark planned tests separately from measured results.

- Work in the order in [delivery](docs/09-delivery.md). Start with the storage fixture, policy function, and one tracking test. Use Node 24, ECMAScript modules, native Web APIs, parameterized SQLite and Node's built-in test runner. Add Wrangler as a locked development dependency. Keep n8n separate.
- Keep the policy deterministic. Inject UTC time, IDs and fault flags for tests. The model extracts suggestions. Only server code authorizes a change, verifies it and controls case state. The desk and the simulator use the same policy as WhatsApp.
- Keep private routes separate from the agent function. Use synthetic identities and a test-only organization. Never import customer data, initiate a payment, buy a number, enable a paid service, send messages to other people or deploy as part of a local test.
- Follow [the contracts](docs/03-contracts.md) for inputs, response fields and examples. Never add undocumented Kipps URLs. Never place keys in prompts, logs, exports, screenshots, command history or source. Fail closed on missing secrets.
- A human-owned case cannot receive AI answers. Keep the packet and manual queue durable. Never infer confirmation from a thank-you, timeout, Inbox status or model response.

## Completion checks for each change

Once scaffolded, run `npm.cmd test` and the local integration checks in [08](docs/08-tests.md). Include at least one negative test for every new policy branch. Re-run the duplicate confirmation and manual ownership tests after any state change. Use only local Wrangler bindings during development.

Update the relevant guide, fixtures, tests and export together if a contract changes. Record actual command results, failures and skipped live checks separately. Never present a planned test, scripted transcript or grant estimate as an observed result.
