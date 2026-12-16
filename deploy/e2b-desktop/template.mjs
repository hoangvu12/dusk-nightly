import { defaultBuildLogger, Template, waitForPort } from "e2b";

const name = process.env.DUSK_E2B_TEMPLATE || "dusk-desktop";
const websocat = "https://github.com/vi/websocat/releases/download/v1.14.0/websocat.x86_64-unknown-linux-musl";

const start = `#!/bin/sh
set -eu
mkdir -p /run/sshd
/usr/sbin/sshd
pgrep -x dockerd >/dev/null || { dockerd >/var/log/dockerd.log 2>&1 & }
tries=0
until docker info >/dev/null 2>&1; do
  tries=$((tries + 1))
  [ "$tries" -lt 120 ] || { tail -n 30 /var/log/dockerd.log >&2; exit 1; }
  sleep 0.5
done
exec websocat -b --exit-on-eof ws-l:0.0.0.0:8081 tcp:127.0.0.1:22
`;

const sshd = `PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowUsers user
`;

const template = Template()
  .fromUbuntuImage("24.04")
  .aptInstall(["openssh-server", "docker.io", "iptables", "ca-certificates", "curl", "procps"])
  .runCmd([
    `curl -fsSL -o /usr/local/bin/websocat ${websocat}`,
    "chmod 0755 /usr/local/bin/websocat",
    `printf '%s' '${sshd}' > /etc/ssh/sshd_config.d/dusk.conf`,
    `printf '%s' '${start}' > /usr/local/bin/dusk-e2b-start`,
    "chmod 0755 /usr/local/bin/dusk-e2b-start",
    "usermod -aG docker user",
  ], { user: "root" })
  .setStartCmd("sudo /usr/local/bin/dusk-e2b-start", waitForPort(8081));

const built = await Template.build(template, name, { cpuCount: 2, memoryMB: 4096, onBuildLogs: defaultBuildLogger() });
console.log(`built E2B template ${built.name} (${built.templateId})`);
