import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIO_PROFILES } from "./fixtures/journeys.mjs";

test("All 15 reusable daily-life scenario profiles exist and execute independently", async () => {
  assert.equal(SCENARIO_PROFILES.length, 15);
  for (const profile of SCENARIO_PROFILES) {
    await profile.run();
  }
});
