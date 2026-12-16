import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { COMPUTER_ALIAS_PREFIX, E2B_COMPUTER_ALIAS_PREFIX, type WireComputer } from "../../shared/computers.ts";
import { autoHostName, serveComputerHosts } from "../computer-hosts.ts";
import { loadEnvironmentId } from "../environment.ts";
import { createAutoComputer, probeBox, type Trouble } from "./auto-computer.ts";
import { createE2bComputers, type SandboxPlan } from "./e2b-computers.ts";
import { installKeyWithPassword } from "./ssh-password.ts";
import { createComputerChoice } from "./computer-choice.ts";
import { writeFileAtomicIfChanged } from "../atomic.ts";
import type { SharedDoc } from "../home/docs.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { SavedSecretsUnavailable, type SavedSecretStore } from "../saved-secrets.ts";
import { serverLine, type ServerLineKey } from "../server-lines.ts";
import type { BotRecord, Store } from "../store.ts";
import { VPS_COMPUTERS_CONFIG, VPS_SSH_DIR, sshConfigPath } from "../vps-ssh.ts";

const APPLY_MS = 2_000;
const VAULT_OWNER = "computers";
const ID = /^[a-f0-9]{12}$/;
const ADDRESS = /^(?:([A-Za-z0-9._-]{1,64})@)?([A-Za-z0-9](?:[A-Za-z0-9.-]{0,252}))(?::(\d{1,5}))?$/;
const PRIVATE_KEY = /^-----BEGIN [A-Z ]*PRIVATE KEY-----\n[\s\S]+\n-----END [A-Z ]*PRIVATE KEY-----$/;

const E2B_KEY = /^e2b_[A-Za-z0-9]{16,128}$/;
const LOGIN_TOKEN = /^[A-Za-z0-9._~+=-]{8,512}$/;
const PASSWORD = /^[^\r\n\0]{1,1024}$/;
const LOGINS = ["key", "token", "password"] as const;

const sshComputerSchema = z.object({
  id: z.string().regex(ID),
  kind: z.literal("ssh"),
  name: z.string().trim().min(1).max(60),
  user: z.string().optional(),
  host: z.string(),
  port: z.number().int().min(1).max(65_535).optional(),
  login: z.enum(LOGINS).default("key"),
});
const e2bComputerSchema = z.object({ id: z.string().regex(ID), kind: z.literal("e2b"), name: z.string().trim().min(1).max(60) });
const computerSchema = z.discriminatedUnion("kind", [sshComputerSchema, e2bComputerSchema]);
type Computer = z.infer<typeof computerSchema>;
type SshComputer = z.infer<typeof sshComputerSchema>;
const listSchema = z.object({
  computers: z.array(computerSchema).default([]),
  removed: z.array(z.object({ id: z.string(), kind: z.enum(["ssh", "e2b"]).default("ssh"), name: z.string() })).default([]),
});
type List = z.infer<typeof listSchema>;
const newComputer = z.object({ kind: z.enum(["ssh", "e2b"]).default("ssh"), login: z.enum(LOGINS).default("key"), name: z.string().trim().min(1).max(60), address: z.string().trim().default(""), secret: z.string() });

const aliasOf = (computer: Pick<Computer, "id" | "kind">) => `${computer.kind === "e2b" ? E2B_COMPUTER_ALIAS_PREFIX : COMPUTER_ALIAS_PREFIX}${computer.id}`;
const secretLabel = (computer: Pick<Computer, "id">) => `Computer key ${computer.id}`;
const passwordLabel = (computer: Pick<Computer, "id">) => `Computer password ${computer.id}`;
const addressOf = (computer: Computer) => computer.kind === "e2b" ? "E2B" : `${computer.user ? `${computer.user}@` : ""}${computer.host}${computer.port ? `:${computer.port}` : ""}`;
const wire = (computer: Computer): WireComputer => ({ id: computer.id, kind: computer.kind, name: computer.name, address: addressOf(computer), alias: aliasOf(computer) });

type Made = { computer: Computer; secret: string; password?: string } | { error: string };
type NewBody = z.infer<typeof newComputer>;

function sshComputer(body: NewBody): Made {
  const address = ADDRESS.exec(body.address);
  if (!address) return { error: "The address is a host name or IP, with user@ before it and :port after it if needed." };
  const [, user, host, port] = address;
  if (port && Number(port) > 65_535) return { error: "The port is a number up to 65535." };
  const computer: SshComputer = { id: randomBytes(6).toString("hex"), kind: "ssh", name: body.name, host: host!, ...(user ? { user } : {}), ...(port ? { port: Number(port) } : {}), login: body.login };
  if (body.login === "token") {
    if (user) return { error: "With a token, the address is only the host and port: the token is the user name." };
    const token = body.secret.trim();
    if (!LOGIN_TOKEN.test(token)) return { error: "The token is letters, digits and . _ ~ + = - only." };
    return { computer, secret: token };
  }
  if (body.login === "password") {
    if (!user) return { error: "With a password, the address starts with the user name: user@host." };
    if (!PASSWORD.test(body.secret)) return { error: "The password is one line, up to 1024 characters." };
    return { computer, secret: "", password: body.secret };
  }
  const secret = body.secret.replace(/\r\n/g, "\n").trim();
  if (!PRIVATE_KEY.test(secret)) return { error: "The key is an SSH private key, starting with -----BEGIN and ending with PRIVATE KEY-----." };
  return { computer, secret };
}

function e2bComputer(body: NewBody): Made {
  const secret = body.secret.trim();
  if (!E2B_KEY.test(secret)) return { error: "The key is an E2B API key, starting with e2b_." };
  return { computer: { id: randomBytes(6).toString("hex"), kind: "e2b", name: body.name }, secret };
}

export interface ComputersDeps {
  dataDir: string;
  vault: Pick<SavedSecretStore, "adopt" | "find" | "list" | "remove">;
  store: Pick<Store, "bots" | "bot" | "tasks" | "patchBot" | "patchTask" | "appendMessage">;
  language(): string | undefined;
  botChanged(bot: BotRecord): void;
}

const FELL_BACK: Record<Trouble, ServerLineKey> = {
  unreachable: "server.computers.autoUnreachable", cooldown: "server.computers.autoCooldown", full: "server.computers.autoFull", e2bUnusable: "server.computers.autoE2bUnusable",
};

export function startComputers(deps: ComputersDeps) {
  const file = join(deps.dataDir, "computers.json");
  const sshDir = join(deps.dataDir, VPS_SSH_DIR);
  const keysDir = join(sshDir, "keys");

  const load = (): List => {
    try {
      return listSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    } catch {
      return listSchema.parse({});
    }
  };
  const save = (list: List) => writeFileAtomicIfChanged(file, `${JSON.stringify(list, null, 2)}\n`);

  function moveBotsOffRemoved(list: List): void {
    for (const bot of deps.store.bots) {
      const gone = list.removed.find((one) => bot.vpsAlias === aliasOf(one));
      if (!gone) continue;
      const wasThere = bot.computer === "cloud";
      if (wasThere) for (const task of deps.store.tasks(bot.id)) if (task.surface === "cloud") deps.store.patchTask(bot.id, task.threadId, { surface: undefined, surfaceSource: undefined });
      const next = deps.store.patchBot(bot.id, { vpsAlias: undefined, ...(wasThere ? { computer: undefined } : {}) });
      if (wasThere) deps.store.appendMessage(bot.threadId, { role: "bot", kind: "activity", tool: { name: serverLine(deps.language(), "server.computers.removed", { name: gone.name }), ok: true } });
      if (next) deps.botChanged(next);
    }
  }

  function writeSshHosts(list: List): void {
    let keys: Array<{ computer: SshComputer; key: string }>;
    try {
      keys = list.computers.flatMap((computer) => {
        if (computer.kind !== "ssh") return [];
        const found = deps.vault.find(secretLabel(computer), VAULT_OWNER);
        return found ? [{ computer, key: found.value }] : [];
      });
    } catch (error) {
      if (error instanceof SavedSecretsUnavailable) return;
      throw error;
    }
    mkdirSync(keysDir, { recursive: true, mode: 0o700 });
    const sshBlock = ({ computer, key }: { computer: SshComputer; key: string }, host: string) => [
      `Host ${host}`,
      `  HostName ${computer.host}`,
      ...(computer.login === "token" ? [`  User ${key}`, "  IdentityFile none"] : [
        ...(computer.user ? [`  User ${computer.user}`] : []),
        `  IdentityFile ${sshConfigPath(join(keysDir, computer.id))}`,
      ]),
      ...(computer.port ? [`  Port ${computer.port}`] : []),
      "  IdentitiesOnly yes",
      `  HostKeyAlias ${aliasOf(computer)}`,
      `  UserKnownHostsFile ${sshConfigPath(join(sshDir, "known_hosts"))}`,
      "  StrictHostKeyChecking accept-new",
      "",
    ].join("\n");
    const blocks = keys.map((box) => {
      if (box.computer.login !== "token") writeFileAtomicIfChanged(join(keysDir, box.computer.id), `${box.key.replace(/\r\n/g, "\n").trim()}\n`, { mode: 0o600 });
      return sshBlock(box, aliasOf(box.computer));
    });
    const autoBlocks = [...auto.choices()].map(([botId, choice]) => {
      const box = keys.find(({ computer }) => computer.id === choice.computerId);
      if (box) return sshBlock(box, autoHostName(botId));
      return list.computers.some((computer) => computer.id === choice.computerId) ? e2b.hostBlock(choice.computerId, botId, autoHostName(botId)) : "";
    });
    const kept = new Set(keys.filter(({ computer }) => computer.login !== "token").map(({ computer }) => computer.id));
    for (const name of readdirSync(keysDir)) if (!kept.has(name)) rmSync(join(keysDir, name), { force: true });
    const config = join(sshDir, VPS_COMPUTERS_CONFIG);
    const text = blocks.join("") + e2b.hostBlocks(e2bIds(list)) + autoBlocks.join("");
    if (text) writeFileAtomicIfChanged(config, text, { mode: 0o600 });
    else if (existsSync(config)) rmSync(config);
  }

  const e2bIds = (list: List) => list.computers.filter((computer) => computer.kind === "e2b").map((computer) => computer.id);
  const e2b = createE2bComputers({
    dataDir: deps.dataDir,
    apiKey(computerId) {
      try { return deps.vault.find(secretLabel({ id: computerId }), VAULT_OWNER)?.value ?? null; }
      catch (error) { if (error instanceof SavedSecretsUnavailable) return null; throw error; }
    },
    hostsChanged: () => writeSshHosts(load()),
  });
  const environmentId = loadEnvironmentId(deps.dataDir);
  const auto = createAutoComputer({
    file: join(deps.dataDir, "auto-computers.json"),
    computers: () => load().computers.map(wire),
    probe: (boxAlias, botId) => probeBox(boxAlias, botId, environmentId),
    wakeE2b: (computerId, botId) => e2b.wake(computerId, botId),
    e2bActivity: (computerId, botId) => e2b.activity(computerId, botId),
    fellBack(botId, box, trouble, sandbox) {
      const bot = deps.store.bot(botId);
      if (!bot) return;
      const busy = deps.store.tasks(botId).filter((task) => task.busy).map((task) => task.threadId);
      const line = serverLine(deps.language(), FELL_BACK[trouble], { box: box.name, e2b: sandbox.name });
      for (const threadId of busy.length ? busy : [bot.threadId]) deps.store.appendMessage(threadId, { role: "bot", kind: "activity", tool: { name: line, ok: true } });
    },
    hostsChanged: () => writeSshHosts(load()),
  });
  const choice = createComputerChoice({ dataDir: deps.dataDir, computers: () => load().computers.map(wire) });
  serveComputerHosts({
    wake: (computerId, botId) => e2b.wake(computerId, botId),
    activity: (computerId, botId) => e2b.activity(computerId, botId),
    ownerHasComputers: () => load().computers.length > 0,
    settleAuto: (botId) => auto.settle(botId),
    autoActivity: (botId) => auto.activity(botId),
    threadComputerAlias: (botId, threadId) => choice.alias(botId, threadId),
    label(host, owner) {
      const computers = load().computers;
      const decided = owner?.kind === "auto" ? auto.choices().get(owner.botId)?.computerId : owner?.computerId;
      const named = computers.find((computer) => computer.id === decided || aliasOf(computer) === host);
      return named?.name ?? (owner?.kind === "auto" ? computers.find((computer) => computer.kind === "ssh")?.name ?? null : null);
    },
    inSshConfig(host) {
      const config = join(sshDir, VPS_COMPUTERS_CONFIG);
      return existsSync(config) && readFileSync(config, "utf8").split("\n").includes(`Host ${host}`);
    },
  });

  let settling: Promise<void> | null = null;
  const sandboxPlan = (computerId: string, botId: string): SandboxPlan => {
    const bot = deps.store.bot(botId) as (BotRecord & { movedTo?: unknown }) | null | undefined;
    if (!bot) return "remove";
    if (bot.movedTo) return "leave";
    const onCloud = bot.computer === undefined || bot.computer === "cloud";
    const onThisE2b = onCloud && (!bot.vpsAlias || bot.vpsAlias === aliasOf({ id: computerId, kind: "e2b" }));
    return onThisE2b || choice.chosenByThreadsOf(botId).has(computerId) ? "keep" : "pause";
  };

  function apply(): void {
    const list = load();
    moveBotsOffRemoved(list);
    auto.keepOnly(new Set(deps.store.bots.map((bot) => bot.id)));
    writeSshHosts(list);
    settling ??= e2b.settleBots(sandboxPlan, e2bIds(list))
      .catch((error: unknown) => console.warn(`computers: ${(error as Error).message}`))
      .finally(() => { settling = null; });
  }

  const timer = setInterval(() => {
    try {
      apply();
    } catch (error) {
      console.warn(`computers: ${(error as Error).message}`);
    }
  }, APPLY_MS);
  timer.unref();

  const doc: SharedDoc = {
    name: "computers",
    stamp: () => JSON.stringify(load()),
    read: () => load(),
    write(value) {
      save(listSchema.parse(value));
      apply();
    },
    merge(home, joining) {
      const [ours, theirs] = [listSchema.parse(home), listSchema.parse(joining)];
      const removed = [...new Map([...theirs.removed, ...ours.removed].map((one) => [one.id, one])).values()];
      const gone = new Set(removed.map((one) => one.id));
      const computers = [...new Map([...theirs.computers, ...ours.computers].map((one) => [one.id, one])).values()].filter((one) => !gone.has(one.id));
      return { computers, removed };
    },
  };

  const routes: RouteHandler = async ({ req, res, path, method, json, readBody }) => {
    if (path === "/api/computers") {
      if (method === "GET") return json(res, 200, { computers: load().computers.map(wire) });
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = newComputer.safeParse(await readBody(req, 64_000));
      if (!body.success) return json(res, 400, { error: "Send a name, an address and a key." });
      const made = body.data.kind === "e2b" ? e2bComputer(body.data) : sshComputer(body.data);
      if ("error" in made) return json(res, 400, { error: made.error });
      const { computer, password } = made;
      let { secret } = made;
      const list = load();
      if (list.computers.some((one) => one.name.toLowerCase() === body.data.name.toLowerCase())) return json(res, 409, { error: `A computer named ${body.data.name} is already added.` });
      if (password !== undefined && computer.kind === "ssh") {
        try {
          mkdirSync(sshDir, { recursive: true, mode: 0o700 });
          secret = await installKeyWithPassword({ host: computer.host, user: computer.user!, port: computer.port }, password, { alias: aliasOf(computer), knownHosts: join(sshDir, "known_hosts") });
        } catch (error) {
          return json(res, 400, { error: (error as Error).message });
        }
      }
      try {
        if (password !== undefined) deps.vault.adopt({ label: passwordLabel(computer), bots: [VAULT_OWNER], value: password });
        deps.vault.adopt({ label: secretLabel(computer), bots: [VAULT_OWNER], value: secret });
      } catch (error) {
        return json(res, error instanceof SavedSecretsUnavailable ? 503 : 400, { error: (error as Error).message });
      }
      save({ ...list, computers: [...list.computers, computer] });
      apply();
      return json(res, 201, { computer: wire(computer) });
    }
    const match = /^\/api\/computers\/([a-f0-9]{12})$/.exec(path);
    if (!match) return PASS;
    if (method !== "DELETE") return json(res, 405, { error: "method not allowed" });
    const list = load();
    const computer = list.computers.find((one) => one.id === match[1]);
    if (!computer) return json(res, 404, { error: "No such computer." });
    if (computer.kind === "e2b") {
      try {
        await e2b.remove(computer.id);
      } catch (error) {
        return json(res, 502, { error: `${computer.name} is kept: its bots' sandboxes could not be removed from E2B (${(error as Error).message}).` });
      }
    }
    save({ computers: list.computers.filter((one) => one !== computer), removed: [...list.removed, { id: computer.id, kind: computer.kind, name: computer.name }] });
    for (const secret of deps.vault.list().filter((one) => one.label === secretLabel(computer) || one.label === passwordLabel(computer))) deps.vault.remove(secret.id);
    apply();
    return json(res, 200, { computers: load().computers.map(wire) });
  };

  return { doc, routes, choice: choice.route };
}
