import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { blockingRules, createWindowsFirewall, elevatedFixCommand, firewallReportScript } from "./windows-firewall.mjs";

const EXE = "C:\\Users\\person\\AppData\\Local\\Programs\\duskbot\\dusk bot.exe";
const ENV = { SystemRoot: "C:\\Windows" };
const POWERSHELL = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const report = (name) => readFileSync(new URL(`./fixtures/windows-firewall/${name}.json`, import.meta.url), "utf8");
const decoded = (args) => Buffer.from(args[args.indexOf("-EncodedCommand") + 1], "base64").toString("utf16le");

test("finds the Block rules Windows made on a Public-only answer, which cover Tailscale's Private network", () => {
  assert.deepEqual(blockingRules(report("public-only-answer")), [
    `TCP Query User{6F1A2B3C-0D4E-4F5A-8B6C-7D8E9F0A1B2C}${EXE}`,
    `UDP Query User{0A9B8C7D-6E5F-4A3B-9C2D-1E0F2A3B4C5D}${EXE}`,
  ]);
  assert.deepEqual(blockingRules(report("one-rule-any-profile")), [`TCP Query User{6F1A2B3C-0D4E-4F5A-8B6C-7D8E9F0A1B2C}${EXE}`]);
});

test("finds nothing once the rules allow, or when no Block rule covers the profile Tailscale is on", () => {
  assert.deepEqual(blockingRules(report("after-fix")), []);
  assert.deepEqual(blockingRules(report("tailscale-public")), []);
  assert.deepEqual(blockingRules(report("disabled-and-outbound")), []);
  assert.deepEqual(blockingRules(report("no-tailscale")), []);
});

test("reads only this app's own rules and the Tailscale adapter's profile", () => {
  const script = firewallReportScript("C:\\Apps\\o'dusk\\dusk bot.exe");
  assert.match(script, /Where-Object \{ \$_\.Program -eq 'C:\\Apps\\o''dusk\\dusk bot\.exe' \} \| Get-NetFirewallRule/);
  assert.match(script, /Get-NetConnectionProfile \| Where-Object \{ \$_\.InterfaceAlias -match 'Tailscale' \}/);
  assert.doesNotMatch(script, /Set-NetFirewallRule/);
});

test("the fix starts the system PowerShell elevated, once, to turn this app's inbound Block rules into Allow", () => {
  const { file, args } = elevatedFixCommand(EXE, ENV);
  assert.equal(file, POWERSHELL);
  const elevate = decoded(args);
  assert.match(elevate, /^Start-Process -FilePath 'C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList /);
  const inner = Buffer.from(/'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(elevate)[1], "base64").toString("utf16le");
  assert.equal(inner, `Get-NetFirewallApplicationFilter | Where-Object { $_.Program -eq '${EXE}' } | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Set-NetFirewallRule -Action Allow`);
});

function fakePowerShell(outputs) {
  const calls = [];
  const execFile = (file, args, _options, done) => {
    calls.push({ file, script: decoded(args) });
    const next = outputs.shift();
    queueMicrotask(() => (next instanceof Error ? done(next) : done(null, next)));
  };
  return { execFile, calls };
}

test("checks on start, and after the elevated fix runs checks again so the notice can go", async () => {
  const shell = fakePowerShell([report("public-only-answer"), "", report("after-fix")]);
  const firewall = createWindowsFirewall({ exe: EXE, env: ENV, execFile: shell.execFile });
  assert.deepEqual(await firewall.check(), { blocked: true });
  assert.deepEqual(await firewall.fix(), { blocked: false });
  assert.deepEqual(shell.calls.map((call) => call.script.split(" ")[0]), ["$ErrorActionPreference", "Start-Process", "$ErrorActionPreference"]);
  assert.ok(shell.calls.every((call) => call.file === POWERSHELL));
});

test("a refused UAC prompt changes nothing and says so", async () => {
  const shell = fakePowerShell([new Error("The operation was canceled by the user.")]);
  const firewall = createWindowsFirewall({ exe: EXE, env: ENV, execFile: shell.execFile });
  await assert.rejects(firewall.fix(), { message: "Windows didn't allow the change, so the firewall still blocks dusk bot." });
  assert.equal(shell.calls.length, 1);
});
