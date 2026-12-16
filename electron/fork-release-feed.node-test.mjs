import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createAppUpdater, newer, setupIn, setupSources } from "./app-update.mjs";
import { appImageSources } from "./app-update-linux.mjs";

const FORK = "https://github.com/hoangvu12/dusk-nightly/releases";
const RUNNING = "0.2.47-nightly.202612150300", NEXT = "0.2.47-nightly.202612160300";
const SETUP = `DuskBot-${NEXT}-setup.exe`;
const sha = (value) => createHash("sha256").update(value).digest("hex");
const { privateKey } = generateKeyPairSync("ed25519");
const keys = [{ kid: "nightly-test", x: createPublicKey(privateKey).export({ format: "jwk" }).x }];

function manifest(version, sums, key = privateKey) {
  const head = `r1.nightly-test.${Buffer.from(JSON.stringify({ v: 1, kind: "desktop", name: "dusk bot", version, sha256: sha(sums), signedAt: 1 })).toString("base64url")}`;
  return JSON.stringify({ v: 1, version, sha256sums: sha(sums), signature: `${head}.${sign(null, Buffer.from(head), key).toString("base64url")}` });
}

function windowsInstall({ manifestKey = privateKey } = {}) {
  const exe = Buffer.from("next setup bytes");
  const sums = `${sha(exe)}  ${SETUP}\n${sha("zip")}  DuskBot-${NEXT}-win-x64.zip\n`;
  const files = new Map([
    [`${FORK}/download/feed/latest.json`, manifest(NEXT, sums, manifestKey)],
    [`${FORK}/download/v${NEXT}/SHA256SUMS`, sums],
    [`${FORK}/download/v${NEXT}/${SETUP}`, exe],
  ]);
  const w = { fetched: [], prepared: [], dir: mkdtempSync(join(tmpdir(), "dusk-fork-update-")) };
  w.updater = createAppUpdater({
    current: RUNNING, arch: "x64", dir: w.dir, keys, platform: "win32", signed: async () => true, asset: setupIn, sources: setupSources,
    installer: { prepare: async (file, version) => { w.prepared.push({ version, bytes: readFileSync(file, "utf8") }); }, install: () => {} },
    quiet: async () => false, fallback: { check: async () => null }, download: { wait: async () => {} }, timers: { setTimeout: () => 0, clearTimeout: () => {} },
    fetchImpl: async (url) => {
      w.fetched.push(url);
      const body = files.get(url);
      if (!url.startsWith(FORK)) throw new TypeError("fetch failed: blocked in this test");
      return body === undefined ? new Response("no", { status: 404 }) : new Response(body, { headers: { "content-length": String(Buffer.byteLength(body)) } });
    },
  });
  return w;
}

test("a nightly is newer than the one before it and older than the release it leads up to", () => {
  assert.equal(newer(NEXT, RUNNING), true);
  assert.equal(newer(RUNNING, NEXT), false);
  assert.equal(newer("0.2.47", NEXT), true);
  assert.equal(newer("0.2.48-nightly.202612010000", "0.2.47"), true);
  assert.equal(newer("0.2.47-beta.1", "0.2.46"), false);
});

test("a windows install takes the next nightly's installer from the fork's releases and asks nothing else", async () => {
  const w = windowsInstall();
  assert.equal(await w.updater.check(), NEXT);
  assert.deepEqual(w.prepared, [{ version: NEXT, bytes: "next setup bytes" }]);
  assert.deepEqual(w.fetched.filter((url) => !url.startsWith(FORK)), []);
  assert.deepEqual(w.fetched, [`${FORK}/download/feed/latest.json`, `${FORK}/download/v${NEXT}/SHA256SUMS`, `${FORK}/download/v${NEXT}/${SETUP}`]);
  rmSync(w.dir, { recursive: true, force: true });
});

test("an AppImage downloads only its own release file", () => {
  const image = `DuskBot-${NEXT}-x86_64.AppImage`;
  assert.deepEqual(appImageSources(NEXT, image), [`${FORK}/download/v${NEXT}/${image}`]);
});
test("a manifest another key signed installs nothing", async () => {
  const w = windowsInstall({ manifestKey: generateKeyPairSync("ed25519").privateKey });
  assert.equal(await w.updater.check(), null);
  assert.deepEqual(w.prepared, []);
  assert.deepEqual(w.fetched.filter((url) => !url.startsWith(FORK)), []);
  rmSync(w.dir, { recursive: true, force: true });
});
