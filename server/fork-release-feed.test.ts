import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { releaseManifest } from "../scripts/release-manifest.ts";
import { RELEASE_FEED, runUpdate, type UpdateProbes } from "./cli-update.ts";
import { createUpdateChecker, DESKTOP_MANIFEST_URL, resetDesktopUpdateCacheForTests } from "./update-check.ts";

const FORK = "https://github.com/hoangvu12/dusk-nightly/releases";
const RUNNING = "0.2.47-nightly.202612150300";
const NEXT = "0.2.47-nightly.202612160300";

const keyPair = (kid: string) => {
  const pair = generateKeyPairSync("ed25519");
  return { kid, x: pair.publicKey.export({ format: "jwk" }).x!, signing: `${kid}:${pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url")}` };
};
const ours = keyPair("nightly-test"), stranger = keyPair("nightly-test");
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

async function fakeFeed(manifest: (sums: string) => unknown) {
  const tgz = Buffer.from(`the ${NEXT} package`);
  const sums = `${sha("exe")}  DuskBot-${NEXT}-setup.exe\n${sha(tgz)}  duskbot-${NEXT}.tgz\n`;
  const files = new Map<string, string | Buffer>([
    ["/download/feed/latest.json", JSON.stringify(manifest(sums))],
    [`/download/v${NEXT}/SHA256SUMS`, sums],
    [`/download/v${NEXT}/duskbot-${NEXT}.tgz`, tgz],
  ]);
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    const path = req.url ?? "";
    asked.push(path);
    if (path.startsWith("/objects")) {
      const body = files.get(path.slice("/objects".length));
      return body === undefined ? res.writeHead(404).end() : res.writeHead(200).end(body);
    }
    return files.has(path) ? res.writeHead(302, { location: `/objects${path}` }).end() : res.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, asked, close: () => new Promise<void>((done) => server.close(() => done())) };
}

let feed: Awaited<ReturnType<typeof fakeFeed>> | null = null;
let blocked: string[] = [];
const network = (base: string): typeof fetch => (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith(FORK)) return fetch(base + url.slice(FORK.length), init);
  if (url.startsWith(base)) return fetch(url, init);
  blocked.push(url);
  return Promise.reject(new TypeError("fetch failed: blocked in this test"));
};

beforeEach(() => { blocked = []; vi.stubEnv("DUSK_RELEASE_PUBLIC_KEYS", `${ours.kid}:${ours.x}`); });
afterEach(async () => { await feed?.close(); feed = null; resetDesktopUpdateCacheForTests(); vi.unstubAllEnvs(); });

const signedBy = (key: string) => (sums: string) => releaseManifest(sums, NEXT, key);

describe("updates come from the fork's own releases", () => {
  it("looks for the signed manifest in the fork's feed release", () => {
    expect(DESKTOP_MANIFEST_URL).toBe(`${FORK}/download/feed/latest.json`);
    expect(RELEASE_FEED).toBe(`${FORK}/download`);
  });

  it("the server's update check finds the next nightly from the fork's feed and asks nothing else", async () => {
    feed = await fakeFeed(signedBy(ours.signing));
    const check = createUpdateChecker({ current: RUNNING, install: "npm", fetch: network(feed.base), keys: [ours] });
    expect(await check()).toEqual({ current: RUNNING, install: "npm", available: true, latest: NEXT,
      releaseUrl: `${FORK}/tag/v${NEXT}`, command: "duskbot update", restart: true });
    expect(feed.asked).toEqual(["/download/feed/latest.json", "/objects/download/feed/latest.json"]);
    expect(blocked).toEqual([]);
  });

  it("refuses an unsigned manifest and one signed by another key", async () => {
    for (const manifest of [
      (sums: string) => ({ v: 1, version: NEXT, sha256sums: sha(sums), signature: "(dry run: DUSK_RELEASE_SIGNING_KEY is not set)" }),
      (sums: string) => { vi.stubEnv("DUSK_RELEASE_PUBLIC_KEYS", `${stranger.kid}:${stranger.x}`); return releaseManifest(sums, NEXT, stranger.signing); },
    ]) {
      feed = await fakeFeed(manifest);
      resetDesktopUpdateCacheForTests();
      const check = createUpdateChecker({ current: RUNNING, install: "npm", fetch: network(feed.base), keys: [ours] });
      expect(await check()).toEqual({ current: RUNNING, install: "npm", available: false });
      await feed.close(); feed = null;
    }
    expect(blocked).toEqual([]);
  });

  it("duskbot update installs the next nightly from the feed after checking it against the signed sums", async () => {
    feed = await fakeFeed(signedBy(ours.signing));
    const prefix = mkdtempSync(join(tmpdir(), "dusk-fork-feed-"));
    try {
      const packageDir = join(prefix, "lib", "node_modules", "duskbot");
      mkdirSync(join(packageDir, "dist-server"), { recursive: true });
      writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name: "duskbot", version: RUNNING }));
      const installed: string[] = [], out: string[] = [], err: string[] = [];
      const probes: UpdateProbes = {
        current: RUNNING, serverRoot: join(packageDir, "dist-server"), dataDir: join(prefix, "data"), platform: "linux", home: prefix, isRoot: false, isTTY: false,
        env: { DUSK_RELEASE_FEED: `${feed.base}/download`, DUSK_RELEASE_PUBLIC_KEYS: `${ours.kid}:${ours.x}` },
        fetch: network(feed.base), exists: () => false, writable: () => true, confirm: async () => true,
        run: async (_file, args) => {
          const at = args.indexOf("--prefix");
          if (at >= 0) {
            installed.push(args.at(-1)!);
            const staged = join(args[at + 1]!, "lib", "node_modules", "duskbot");
            mkdirSync(staged, { recursive: true });
            writeFileSync(join(staged, "package.json"), JSON.stringify({ name: "duskbot", version: NEXT }));
          }
          return { code: 0, stdout: args.at(-1) === "--version" ? `${NEXT}\n` : "", stderr: "" };
        },
        tmpDir: () => mkdtempSync(join(prefix, "dl-")), log: (line) => out.push(line), error: (line) => err.push(line), progress: () => {},
      };
      expect(await runUpdate({ command: "update", check: false, yes: true, json: false, verbose: true }, probes)).toBe(0);
      expect(err).toEqual([]);
      expect(out).toContain(`Installed dusk bot ${NEXT}.`);
      expect(installed).toEqual([expect.stringMatching(new RegExp(`duskbot-${NEXT.replace(/\./g, "\\.")}\\.tgz$`))]);
      expect(new Set(feed.asked.filter((path) => !path.startsWith("/objects")))).toEqual(new Set([
        "/download/feed/latest.json", "/download/feed/changelog.json", `/download/v${NEXT}/SHA256SUMS`, `/download/v${NEXT}/duskbot-${NEXT}.tgz`,
      ]));
      expect(blocked).toEqual([]);
    } finally {
      rmSync(prefix, { recursive: true, force: true });
    }
  });
});
