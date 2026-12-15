#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface FakeNode { ip: string; user: number; host: string; online?: boolean; dataDirRoot?: string }

const [command, ...rest] = process.argv.slice(2);
const nodes = (JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "tailnet.json"), "utf8")) as { nodes: FakeNode[] }).nodes;
const dataDir = process.env.DUSK_DATA_DIR ?? "";
const view = (node: FakeNode) => ({ HostName: node.host, UserID: node.user, TailscaleIPs: [node.ip], Online: node.online !== false });

if (command === "status" && rest.includes("--json")) {
  const self = nodes.find((node) => node.dataDirRoot && dataDir.startsWith(node.dataDirRoot));
  if (!self) {
    console.log(JSON.stringify({ BackendState: "NeedsLogin" }));
    process.exit(0);
  }
  const peers = nodes.filter((node) => node !== self);
  console.log(JSON.stringify({ BackendState: "Running", Self: view(self), Peer: Object.fromEntries(peers.map((node) => [`nodekey:${node.ip}`, view(node)])) }));
  process.exit(0);
}
if (command === "whois" && rest[0] === "--json") {
  const node = nodes.find((candidate) => candidate.ip === rest[1]);
  if (!node) {
    console.error("peer not found");
    process.exit(1);
  }
  console.log(JSON.stringify({ Node: { Name: `${node.host}.fake.ts.net.` }, UserProfile: { ID: node.user, LoginName: `user${node.user}@fake` } }));
  process.exit(0);
}
console.error(`fake-tailscale: unsupported ${process.argv.slice(2).join(" ")}`);
process.exit(2);
