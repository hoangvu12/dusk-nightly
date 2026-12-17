import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import type { HomeView } from "../shared/home.ts";
import { fakeAgentBrowser } from "./testing/fake-agent-browser.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const USERNAME = "alice@example.com";
const PASSWORD = "fake-on-home-only-8d3a";
const HOME_OFFLINE = "Home is offline, so the Vault can't be read until it is back.";

let browser: Awaited<ReturnType<typeof fakeAgentBrowser>>;
let linked: LinkedServers;
let home: LinkedServer;
let laptopC: LinkedServer;
const homeOutsideBefore = process.env.DUSK_VERIFY_HOME_OUTSIDE;

async function api<T = any>(server: LinkedServer, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  return { status: response.status, body: await response.json() as T };
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const info = statSync(path, { throwIfNoEntry: false });
    if (!info) return [];
    return info.isDirectory() ? filesUnder(path) : info.isFile() ? [path] : [];
  });
}

function textUnlessRemovedSince(path: string): string {
  try {
    return readFileSync(path).toString("latin1");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

const evidence = (server: LinkedServer) => existsSync(`${server.planPath}.evidence.jsonl`)
  ? readFileSync(`${server.planPath}.evidence.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];

describe.skipIf(process.platform === "win32")("The Vault by reference", () => {
  beforeAll(async () => {
    process.env.DUSK_VERIFY_HOME_OUTSIDE = "1";
    browser = await fakeAgentBrowser("https://accounts.example.com/login");
    linked = await launchLinkedServers(["home", "laptop-c"], { scripted: true, env: browser.env });
    [home, laptopC] = linked.servers as [LinkedServer, LinkedServer];
    expect((await api(laptopC, "/api/home", { method: "PUT", body: { home: home.id } })).status).toBe(200);
    for (const deadline = Date.now() + 20_000; !(await api<HomeView>(laptopC, "/api/home")).body.reachable && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 250));
  }, 120_000);

  afterAll(async () => {
    await linked?.close();
    await browser?.close();
    if (homeOutsideBefore === undefined) delete process.env.DUSK_VERIFY_HOME_OUTSIDE;
    else process.env.DUSK_VERIFY_HOME_OUTSIDE = homeOutsideBefore;
  }, 60_000);

  it("fills a login saved on Home from a bot on another Device, which keeps no copy of it", async () => {
    expect((await api(home, "/api/logins", { method: "POST", body: { site: "example.com", username: USERNAME, password: PASSWORD, bots: "all" } })).status).toBe(201);
    expect((await api(laptopC, "/api/config", { method: "PATCH", body: { features: { browser: true, smartSetupChoices: false, llmThreadTitles: false } } })).status).toBe(200);
    const bot = (await api(laptopC, "/api/bots", { method: "POST", body: { name: "Filler" } })).body.bot;
    expect((await api(laptopC, `/api/bots/${bot.id}`, { method: "PATCH", body: { computer: "browser", browserProfile: "guest" } })).status).toBe(200);
    writeFileSync(laptopC.planPath, JSON.stringify({ [bot.id]: { turns: [{ steps: [{ tool: "fill_login", arguments: { submit: false } }], reply: "Filled." }] } }));

    await runControlDusk(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "Sign in to example.com.", "--url", laptopC.url]);
    await expect.poll(() => evidence(laptopC).length, { timeout: 30_000 }).toBe(1);
    const [filled] = evidence(laptopC)[0].evidence.filter((entry: any) => entry.step?.tool === "fill_login").map((entry: any) => entry.response.result);
    expect(filled.content[0].text).toMatch(new RegExp(`^Filled the username and the password for ${USERNAME} on accounts\\.example\\.com\\.`, "u"));
    expect(browser.page.field("#password").value).toBe(PASSWORD);

    expect(existsSync(join(laptopC.dataDir, "logins.json.enc"))).toBe(false);
    for (const path of [...filesUnder(dirname(laptopC.dataDir)), laptopC.logPath]) {
      expect(textUnlessRemovedSince(path).includes(PASSWORD), path).toBe(false);
    }
  }, 90_000);

  it("types a saved password into the browser by placeholder: the field gets it, and the bot's result shows it masked", async () => {
    browser.page.field("#password").value = "";
    const bot = (await api(laptopC, "/api/bots", { method: "POST", body: { name: "Typist" } })).body.bot;
    expect((await api(laptopC, `/api/bots/${bot.id}`, { method: "PATCH", body: { computer: "browser", browserProfile: "guest" } })).status).toBe(200);
    writeFileSync(laptopC.planPath, JSON.stringify({ [bot.id]: { turns: [{ steps: [
      { tool: "use_secret", arguments: { name: "example.com", field: "password" }, capture: { password: "(⟦dusk:[A-Z0-9_]+:[0-9a-f]{16}⟧)" } },
      { server: "browser", tool: "agent_browser_eval", arguments: { script: "document.querySelector('#password').value = '{{password}}'" } },
    ], reply: "Typed." }] } }));

    await runControlDusk(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "Type my example.com password.", "--url", laptopC.url]);
    await expect.poll(() => evidence(laptopC).length, { timeout: 30_000 }).toBe(2);
    expect(browser.page.field("#password").value).toBe(PASSWORD);
    const typed = evidence(laptopC)[1].evidence.find((entry: any) => entry.step?.tool === "agent_browser_eval");
    expect(JSON.stringify(typed.response)).toContain("••••••");
    expect(JSON.stringify(typed.response)).not.toContain(PASSWORD);
    const transcript = JSON.stringify((await api(laptopC, `/api/threads/${bot.threadId}/messages?limit=200`)).body);
    expect(transcript).toContain("🔑 Typist used example.com login on laptop-c");
    expect(transcript).not.toContain(PASSWORD);
  }, 90_000);

  it("reads no login or secret on another Device while Home is stopped", async () => {
    await home.stop();
    await expect.poll(async () => (await api<HomeView>(laptopC, "/api/home")).body.reachable, { timeout: 20_000 }).toBe(false);
    for (const path of ["/api/logins", "/api/saved-secrets"]) {
      expect(await api(laptopC, path), path).toEqual({ status: 503, body: { error: HOME_OFFLINE } });
    }
  }, 60_000);
});
