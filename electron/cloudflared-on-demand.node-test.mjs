import assert from "node:assert/strict";
import test from "node:test";

import { connectorOnceFound } from "./cloudflared-on-demand.mjs";

test("a connector made without cloudflared is made again on the next use, and one with it is kept", async () => {
  const answers = [null, "/data/cloudflared"], made = [];
  const connector = connectorOnceFound(async () => answers.shift(), (binaryPath) => { made.push(binaryPath); return { binaryPath }; });
  assert.deepEqual(await connector(), { binaryPath: null });
  const found = await connector();
  assert.deepEqual(found, { binaryPath: "/data/cloudflared" });
  assert.equal(await connector(), found);
  assert.deepEqual(made, [null, "/data/cloudflared"]);
});

test("two uses at once while cloudflared is found make one connector", async () => {
  const made = [];
  const connector = connectorOnceFound(async () => "/data/cloudflared", (binaryPath) => { made.push(binaryPath); return { binaryPath }; });
  const [a, b] = await Promise.all([connector(), connector()]);
  assert.equal(a, b);
  assert.equal(made.length, 1);
});
