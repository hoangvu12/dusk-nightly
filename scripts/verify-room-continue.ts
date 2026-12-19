// Real app on a disposable fake-engine home: a room, its details and Continue with a bot, in light and dark.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchVerificationServer, runControlDusk } from "./control-dusk.ts";
import { fixtureApi, mountPreview, type MountedPreview } from "./testing/preview-fixture.ts";

const output = process.argv[2] ?? "check-out/room-continue";
mkdirSync(output, { recursive: true });
const fixture = await launchVerificationServer();
let ui: MountedPreview | undefined;
let browser: { close(): Promise<void> } | undefined;
const notes: string[] = [];
try {
  const api = fixtureApi(fixture.info.url);
  const control = (args: string[]) => runControlDusk([...args, "--url", fixture.info.url]);
  await api("PATCH", "/api/config", { language: "en" });
  const nova = (await control(["new-bot", "--name", "Nova"]) as { bot: { id: string } }).bot;
  const quill = (await control(["new-bot", "--name", "Quill"]) as { bot: { id: string } }).bot;
  const { group: room } = await api("POST", "/api/groups", { name: "Launch", memberIds: [nova.id, quill.id], setup: { bulletin: "" } });
  for (const text of ["@Nova check the public launch date", "Thanks. Quill, can you draft the announcement?"]) {
    await api("POST", `/api/groups/${room.id}/messages`, { text, threadId: room.threadId });
    await control(["wait", "--channel", room.id, "--timeout", "60"]);
  }
  const { bots } = await api("GET", "/api/bots?messages=0");
  const quillSeat = bots.find((bot: { teamCopyOf?: string }) => bot.teamCopyOf === quill.id);
  await control(["send", "--bot", quillSeat.id, "--text", "Morning. What's on today?"]);
  await control(["wait", "--bot", quillSeat.id, "--timeout", "60"]);

  ui = await mountPreview(fixture, { entry: "/scripts/testing/threads-preview.tsx", route: "/__room-continue.html", title: "Isolated room UI" });
  const { chromium } = await import(process.env.DUSK_VERIFY_PLAYWRIGHT || "playwright");
  browser = await chromium.launch({ headless: true, executablePath: process.env.DUSK_VERIFY_BROWSER_CHROME || undefined });
  for (const scheme of ["light", "dark"] as const) {
    const context = await (browser as any).newContext({ viewport: { width: 1280, height: 860 }, colorScheme: scheme });
    const page = await context.newPage();
    const shot = async (name: string) => page.screenshot({ path: join(output, `${scheme}-${name}.png`) });
    const step = async (name: string, act: () => Promise<void>) => {
      try { await act(); await page.waitForTimeout(600); await shot(name); } catch (error) { notes.push(`${scheme} ${name}: ${(error as Error).message.split("\n")[0]}`); await shot(`${name}-failed`); }
    };
    const pairing = await api("POST", "/api/auth/pairing", { scopes: ["admin", "client"] });
    await page.goto(ui.previewUrl);
    await page.evaluate(async (code: string) => fetch("/api/auth/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, cookie: true, label: "Room fixture" }) }), pairing.code);
    await page.reload();
    await step("1-room", async () => { await page.getByText("Launch", { exact: true }).first().click(); await page.getByText("check the public launch date").first().waitFor(); });
    await step("2-details", async () => { await page.getByRole("button", { name: "Open settings for Launch" }).first().click(); await page.locator('[data-panel-row="continue-with-bot"]').waitFor(); });
    await step("3-picker", async () => { await page.locator('[data-panel-select="continue-with-bot"]').click(); await page.getByRole("option", { name: "Quill" }).waitFor(); });
    await step("4-draft", async () => { await page.getByRole("option", { name: "Quill" }).click(); await page.waitForFunction(() => [...document.querySelectorAll("textarea")].some((box) => box.value.startsWith("From the room Launch:"))); });
    await context.close();
  }
} catch (error) {
  notes.push(`setup: ${(error as Error).stack ?? error}`);
} finally {
  writeFileSync(join(output, "notes.txt"), `${notes.join("\n") || "every step rendered"}\n`);
  await browser?.close();
  await ui?.close();
  await fixture.close();
}
