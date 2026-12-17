import { afterEach, describe, expect, it } from "vitest";
import { createArtifacts, resendConfig } from "./service.ts";
import { applyIncludedArtifactsMessage, artifactsAvailable, artifactsEnabled, HOME_RECHECK_MS, noteHomeOffered, onArtifactsOfferChange, requestDesktopAccess } from "./access.ts";

const HOME = { adminOrigin: "https://admin.test", machineId: "cloud-1", bootstrapSecret: "s".repeat(43) };
afterEach(() => {
  applyIncludedArtifactsMessage(SIGNED_OUT);
  noteHomeOffered(true);
});

const SIGNED_IN = { type: "duskbot:included-artifacts", access: { url: "https://artifacts.test",
  token: `dusk_ar_${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.${"s".repeat(86)}` } };
const SIGNED_OUT = { type: "duskbot:included-artifacts", access: null };

describe("the Artifacts switch", () => {
  it("is on for a signed-in desktop by default, and DUSK_ARTIFACTS=0 is the off switch", () => {
    expect(artifactsEnabled({})).toBe(true);
    expect(artifactsEnabled({ DUSK_ARTIFACTS: "1" })).toBe(true);
    expect(artifactsEnabled({ DUSK_ARTIFACTS: "0" })).toBe(false);
    applyIncludedArtifactsMessage(SIGNED_IN);
    expect(artifactsAvailable(null, {})).toBe(true);
    expect(artifactsAvailable(null, { DUSK_ARTIFACTS: "0" })).toBe(false);
  });

  it("offers no Artifacts on a server signed in to no dusk account, or whose account service offers none", () => {
    expect(artifactsAvailable(null, {})).toBe(false);
    applyIncludedArtifactsMessage({ ...SIGNED_OUT, offered: false });
    expect(artifactsAvailable(null, {})).toBe(false);
    applyIncludedArtifactsMessage(SIGNED_IN);
    expect(artifactsAvailable(null, {})).toBe(true);
    applyIncludedArtifactsMessage(SIGNED_OUT);
    expect(artifactsAvailable(null, {})).toBe(false);
  });

  it("keeps Artifacts hidden on a Cloud home while the account service offers none, until an answer says otherwise", () => {
    expect(artifactsAvailable(HOME, {})).toBe(true);
    noteHomeOffered(false);
    expect(artifactsAvailable(HOME, {})).toBe(false);
    noteHomeOffered(false);
    expect(artifactsAvailable(HOME, {})).toBe(false);
    noteHomeOffered(true);
    expect(artifactsAvailable(HOME, {})).toBe(true);
  });

  it("tells the apps when signing in or out, or the account service, shows or hides Artifacts, and only then", () => {
    let changes = 0;
    const off = onArtifactsOfferChange(() => { changes++; });
    try {
      applyIncludedArtifactsMessage({ ...SIGNED_OUT, offered: false });
      expect(changes).toBe(0);
      applyIncludedArtifactsMessage(SIGNED_IN);
      expect(changes).toBe(1);
      applyIncludedArtifactsMessage(SIGNED_IN);
      expect(changes).toBe(1);
      applyIncludedArtifactsMessage(SIGNED_OUT);
      expect(changes).toBe(2);
      noteHomeOffered(false);
      noteHomeOffered(true);
      expect(changes).toBe(4);
    } finally { off(); }
  });

  it("asks the desktop's main process for a token and waits for its answer, or gives up after a moment", async () => {
    const posted: unknown[] = [];
    const answered = requestDesktopAccess(5_000, { postMessage: (message) => { posted.push(message); applyIncludedArtifactsMessage({ type: "duskbot:included-artifacts", access: null }); } });
    expect(await answered).toBe("answered");
    expect(posted).toEqual([{ type: "duskbot:artifacts-refresh" }]);
    const started = Date.now();
    await requestDesktopAccess(30, { postMessage: () => {} });
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    expect(await requestDesktopAccess(30, undefined)).toBe("timeout");
    const failing = requestDesktopAccess(5_000, { postMessage: () => { applyIncludedArtifactsMessage({ type: "duskbot:artifacts-refresh-failed" }); } });
    expect(await failing).toBe("failed");
  });

  it("a Cloud home asks the account service once at start, and hides Artifacts when it offers none", async () => {
    let asked = 0;
    const fetch = async () => { asked++; return Response.json({ error: "not_found" }, { status: 404 }); };
    createArtifacts({ cloudHome: HOME, fetch: fetch as typeof globalThis.fetch, botName: () => "Nova", post: () => null });
    await expect.poll(() => artifactsAvailable(HOME, {})).toBe(false);
    expect(asked).toBe(1);
  });

  it("a Cloud home asks again every few minutes, so Artifacts turned on at the account service reach it without a restart", async () => {
    let answer = 404;
    const waits: Array<{ fn: () => void; ms: number }> = [];
    const token = `dusk_ar_${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.${"s".repeat(86)}`;
    const fetch = async () => answer === 404 ? Response.json({ error: "not_found" }, { status: 404 }) : Response.json({ cloudContractVersion: 1, url: "https://artifacts.test", token });
    let changes = 0;
    createArtifacts({ cloudHome: HOME, fetch: fetch as typeof globalThis.fetch, botName: () => "Nova", post: () => null, offerChanged: () => { changes++; }, setTimer: (fn, ms) => { waits.push({ fn, ms }); } });
    await expect.poll(() => waits.length).toBe(1);
    expect(artifactsAvailable(HOME, {})).toBe(false);
    expect(waits[0]!.ms).toBe(HOME_RECHECK_MS);
    expect(HOME_RECHECK_MS).toBeLessThanOrEqual(5 * 60_000);
    answer = 200;
    waits.shift()!.fn();
    await expect.poll(() => artifactsAvailable(HOME, {})).toBe(true);
    expect(changes).toBe(2);
  });

  it("sends every app the config again when a desktop signs in to or out of its dusk account", () => {
    const frames: Array<Record<string, unknown>> = [];
    createArtifacts({ cloudHome: null, botName: () => "Nova", post: () => null, offerChanged: resendConfig((frame) => frames.push(frame), () => ({ features: { artifacts: artifactsAvailable(null, {}) } })) });
    applyIncludedArtifactsMessage(SIGNED_IN);
    expect(frames).toEqual([{ kind: "config", features: { artifacts: true } }]);
    applyIncludedArtifactsMessage({ ...SIGNED_OUT, offered: false });
    expect(frames.at(-1)).toEqual({ kind: "config", features: { artifacts: false } });
    expect(frames).toHaveLength(2);
  });
});
