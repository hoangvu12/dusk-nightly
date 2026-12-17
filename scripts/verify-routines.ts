// Real scheduler, routes, MCP proposal and renderer, only in a disposable home.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchVerificationServer, runControlDusk } from "./control-dusk.ts";
import { fixtureApi, mountPreview, parkUntilSignal, type MountedPreview } from "./testing/preview-fixture.ts";
import { connectMcp } from "../server/testing/mounted-mcp.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixture = await launchVerificationServer();
let ui: MountedPreview | undefined;
const evidence: unknown[] = [];
const api = fixtureApi(fixture.info.url, {
  headers: { origin: fixture.info.url },
  observe: (call) => { if (call.method !== "GET") evidence.push(call); },
});
async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 20_000;
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`Fixture timed out; see ${fixture.info.logPath}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
try {
  const control = (args: string[]) => runControlDusk([...args, "--url", fixture.info.url]);
  await control(["doctor"]);
  await control(["new-bot", "--name", "Pepper"]);
  await control(["new-bot", "--name", "Miso"]);
  const { bots } = await api("GET", "/api/bots");
  const pepper = bots.find((bot: { name: string }) => bot.name === "Pepper");
  const miso = bots.find((bot: { name: string }) => bot.name === "Miso");
  await api("PUT", "/api/config", { profile: { name: "Routines verification" } });
  const gate = join(fixture.info.dataDir, "proposal-finished");
  const wrapper = join(fixture.info.dataDir, "routine-claude.mjs");
  writeFileSync(wrapper, [
    "#!/usr/bin/env node",
    'import { existsSync, readFileSync } from "node:fs";',
    'const at = process.argv.indexOf("--mcp-config");',
    `import { agentsEnv } from ${JSON.stringify(pathToFileURL(join(root, "server/testing/mounted-mcp.ts")).href)};`,
    'const bot = at < 0 ? null : agentsEnv(JSON.parse(readFileSync(process.argv[at + 1], "utf8")).mcpServers?.agents).DUSK_BOT_ID;',
    `process.env.FAKE_CLAUDE_MODE = bot === ${JSON.stringify(miso.id)} ? "exit-early" : existsSync(${JSON.stringify(gate)}) ? "happy" : "slow";`,
    `process.env.FAKE_CLAUDE_SLOW_FINISH_GATE = ${JSON.stringify(gate)};`,
    `await import(${JSON.stringify(pathToFileURL(join(root, "server/testing/fake-claude-cli.ts")).href)});`,
  ].join("\n"), { mode: 0o700 });
  await api("PATCH", "/api/instances/claude", { cli: wrapper });
  await control(["send", "--bot", pepper.id, "--text", "Please schedule a recurring inbox check."]);
  await until(() => existsSync(fixture.fixtureDumpPath));
  const agents = connectMcp(JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")).mcpConfig.mcpServers.agents,
    { HOME: fixture.info.dataDir, USERPROFILE: fixture.info.dataDir, PATH: dirname(process.execPath) });
  try {
    const result = await agents.request("tools/call", {
      name: "create_trigger", arguments: { when: "schedule", name: "Agent-created inbox check", instructions: "Summarize the test inbox. No external services.", schedule: { type: "interval", every_minutes: 5 } },
    });
    if (result.error || result.result?.isError) throw new Error(JSON.stringify(result));
    evidence.push({ tool: "create_trigger", result });
  } finally { await agents.close(); }
  writeFileSync(gate, "finish the isolated setup turn");
  await control(["wait", "--bot", pepper.id, "--timeout", "15"]);
  const { project: resultsFolder } = await api("POST", `/api/bots/${pepper.id}/projects`, { name: "dusk bot management", emoji: "🛠️" });
  const { task: resultsTask } = await api("POST", `/api/bots/${pepper.id}/tasks`, { title: "Fleet health reports", projectId: resultsFolder.id });
  await api("POST", `/api/bots/${pepper.id}/tasks/${pepper.threadId}`, {});
  const manual = await api("POST", "/api/routines", {
    name: "Manual inbox check", prompt: "Summarize the test inbox. No external services.", botId: pepper.id,
    resultsThreadId: resultsTask.threadId,
    enabled: true, schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() + 3_600_000 },
  });
  for (let index = 0; index < 2; index++) {
    const { run } = await api("POST", `/api/routines/${manual.routine.id}/run`);
    await until(async () => (await api("GET", "/api/routines")).runs.some((candidate: { id: string; status: string }) => candidate.id === run.id && candidate.status === "completed"));
  }
  const failed = await api("POST", "/api/routines", {
    name: "Provider failure example", prompt: "Exercise the isolated failing provider.", botId: miso.id,
    enabled: false, schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() + 3_600_000 },
  });
  await api("POST", `/api/routines/${failed.routine.id}/run`);
  const scheduled = await api("POST", "/api/routines", {
    name: "Automatic scheduled check", prompt: "Verify the scheduler dispatches without Run now.", botId: pepper.id,
    enabled: true, schedule: { type: "once", at: Date.now() + 12_000 },
  });
  ui = await mountPreview(fixture, {
    entry: "/scripts/testing/threads-preview.tsx", route: "/__routines.html", title: "Isolated dusk bot Routines",
  });
  console.log(JSON.stringify({ ...fixture.info, previewUrl: ui.previewUrl, pepperId: pepper.id, misoId: miso.id, scheduledRoutineId: scheduled.routine.id, manualRoutineId: manual.routine.id, resultsThreadId: resultsTask.threadId, resultsFolderId: resultsFolder.id }));
  await parkUntilSignal();
} finally {
  const final = await api("GET", "/api/routines").catch(() => null);
  // Ctrl-C can reach the child before this owner reads its API. Preserve the
  // actual persisted records before fixture cleanup, without calling them an API response.
  const routineFile = join(fixture.info.dataDir, "routines.json");
  const persisted = !final && existsSync(routineFile) ? JSON.parse(readFileSync(routineFile, "utf8")) : undefined;
  writeFileSync(`${fixture.info.logPath}.json`, JSON.stringify({ evidence, final, persisted }, null, 2));
  await ui?.close();
  await fixture.close();
}
