import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const binary = process.argv[2];
if (!binary) throw new Error("usage: node scripts/cua-driver-tools.mjs <path to cua-driver>");
const version = execFileSync(binary, ["--version"], { encoding: "utf8" }).trim().split(/\s+/).at(-1);
const driver = spawn(binary, ["mcp"], { stdio: ["pipe", "pipe", "ignore"] });
const frames = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "cua-driver-tools", version: "1" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
];
for (const frame of frames) driver.stdin.write(`${JSON.stringify(frame)}\n`);
let buffer = "";
driver.stdout.setEncoding("utf8");
driver.stdout.on("data", (chunk) => {
  buffer += chunk;
  for (const line of buffer.split("\n").slice(0, -1)) {
    const frame = JSON.parse(line);
    if (frame.id !== 2) continue;
    writeFileSync(fileURLToPath(new URL("../server/cua-driver-tools.json", import.meta.url)), JSON.stringify({ version, tools: frame.result.tools }));
    console.log(`cua-driver ${version}: ${frame.result.tools.length} tools`);
    driver.kill();
    process.exit(0);
  }
  buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
});
