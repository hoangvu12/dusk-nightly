// Windows makes an inbound Block rule for an app whose first "allow access" prompt was answered for Public networks only.
// Tailscale's adapter is usually a Private network, so such a rule keeps the person's other Devices from reaching this
// app's device link while Tailscale still shows the PC online.
import { execFile as nodeExecFile } from "node:child_process";

import { encodedCommand, windowsPowerShell } from "./windows-hello.mjs";

const quoted = (text) => `'${String(text).replaceAll("'", "''")}'`;
const ownRules = (exe) => `Get-NetFirewallApplicationFilter | Where-Object { $_.Program -eq ${quoted(exe)} } | Get-NetFirewallRule`;

export function firewallReportScript(exe) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$tailscale = Get-NetConnectionProfile | Where-Object { $_.InterfaceAlias -match 'Tailscale' } | Select-Object -First 1",
    `$rules = @(${ownRules(exe)} | ForEach-Object { [pscustomobject]@{ name = $_.Name; direction = "$($_.Direction)"; action = "$($_.Action)"; enabled = "$($_.Enabled)"; profile = "$($_.Profile)" } })`,
    "[pscustomobject]@{ tailscale = $(if ($tailscale) { \"$($tailscale.NetworkCategory)\" } else { $null }); rules = $rules } | ConvertTo-Json -Depth 3 -Compress",
  ].join("\n");
}

const FIREWALL_PROFILE = { Private: "Private", Public: "Public", DomainAuthenticated: "Domain" };

export function blockingRules(reportJson) {
  const report = JSON.parse(reportJson);
  const profile = FIREWALL_PROFILE[report?.tailscale];
  if (!profile) return [];
  const rules = Array.isArray(report.rules) ? report.rules : report.rules ? [report.rules] : [];
  return rules.filter((rule) => rule.direction === "Inbound" && rule.action === "Block" && rule.enabled === "True"
    && (rule.profile === "Any" || String(rule.profile).split(", ").includes(profile))).map((rule) => rule.name);
}

export function elevatedFixCommand(exe, env = process.env) {
  const powershell = windowsPowerShell(env);
  const fix = `${ownRules(exe)} | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Set-NetFirewallRule -Action Allow`;
  const elevate = `Start-Process -FilePath ${quoted(powershell)} -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encodedCommand(fix)}'`;
  return { file: powershell, args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand(elevate)] };
}

export function createWindowsFirewall({ exe = process.execPath, env = process.env, execFile = nodeExecFile } = {}) {
  const run = (args) => new Promise((resolve, reject) => {
    execFile(windowsPowerShell(env), args, { windowsHide: true, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
  });
  const check = async () => ({ blocked: blockingRules(await run(["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand(firewallReportScript(exe))])).length > 0 });
  return {
    check,
    async fix() {
      const { args } = elevatedFixCommand(exe, env);
      try {
        await run(args);
      } catch {
        throw new Error("Windows didn't allow the change, so the firewall still blocks dusk bot.");
      }
      return check();
    },
  };
}

export function addFirewallCommands(commands, firewall = createWindowsFirewall()) {
  commands.add("firewall/check", () => firewall.check());
  commands.add("firewall/fix", () => firewall.fix());
}
