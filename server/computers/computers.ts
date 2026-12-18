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
import { readSavedStateOrEmpty, writeFileAtomicIfChanged } from "../atomic.ts";
import type { SharedDoc } from "../home/docs.ts";
import type { HomeVault } from "../home/vault.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { SavedSecretsUnavailable, type SavedSecretStore } from "../saved-secrets.ts";
import { serverLine, type ServerLineKey } from "../server-lines.ts";
import type { BotRecord, Store } from "../store.ts";
import { ONCE_PREFIX, VPS_COMPUTERS_CONFIG, VPS_SSH_DIR, serveSshLogins, sshConfigPath, type SshLogin } from "../vps-ssh.ts";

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
type Answer = { status: number; body: Record<string, unknown> };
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
  homeStore: Pick<SavedSecretStore, "adopt" | "find" | "list" | "remove">;
  home: HomeVault;
  store: Pick<Store, "bots" | "bot" | "tasks" | "patchBot" | "patchTask" | "appendMessage">;
  movedAway(botId: string): boolean;
  language(): string | undefined;
  botChanged(bot: BotRecord): void;
}

const FELL_BACK: Record<Trouble, ServerLineKey> = {
  unreachable: "server.computers.autoUnreachable", cooldown: "server.computers.autoCooldown", full: "server.computers.autoFull", e2bUnusable: "server.computers.autoE2bUnusable",
};

export function startComputers(deps: ComputersDeps) {
  const file = join(deps.dataDir, "computers.json");
  const sshDir = join(deps.dataDir, VPS_SSH_DIR);

  const load = (): List => readSavedStateOrEmpty(file, listSchema, listSchema.parse({}));
  const save = (list: List) => writeFileAtomicIfChanged(file, `${JSON.stringify(list, null, 2)}\n`);
  const secretOf = (computerId: string): string | null => {
    try { return deps.homeStore.find(secretLabel({ id: computerId }), VAULT_OWNER)?.value ?? null; }
    catch (error) { if (error instanceof SavedSecretsUnavailable) return null; throw error; }
  };

  const onHome = deps.home.runOnHome({
    computerList: () => load(),
    computerSecret: (computerId: string) => secretOf(computerId),
    async computerAdd(computer: Computer, secret: string, password: string | null): Promise<Answer> {
      const list = load();
      if (list.computers.some((one) => one.name.toLowerCase() === computer.name.toLowerCase())) return { status: 409, body: { error: `A computer named ${computer.name} is already added.` } };
      try {
        if (password !== null) deps.homeStore.adopt({ label: passwordLabel(computer), bots: [VAULT_OWNER], value: password });
        deps.homeStore.adopt({ label: secretLabel(computer), bots: [VAULT_OWNER], value: secret });
      } catch (error) {
        return { status: error instanceof SavedSecretsUnavailable ? 503 : 400, body: { error: (error as Error).message } };
      }
      save({ ...list, computers: [...list.computers, computer] });
      return { status: 201, body: { computer: wire(computer) } };
    },
    computerRemove(computerId: string): Answer {
      const list = load();
      const computer = list.computers.find((one) => one.id === computerId);
      if (!computer) return { status: 404, body: { error: "No such computer." } };
      save({ computers: list.computers.filter((one) => one !== computer), removed: [...list.removed, { id: computer.id, kind: computer.kind, name: computer.name }] });
      for (const secret of deps.homeStore.list().filter((one) => one.label === secretLabel(computer) || one.label === passwordLabel(computer))) deps.homeStore.remove(secret.id);
      return { status: 200, body: { computers: load().computers.map(wire) } };
    },
  });

  let known: List | null = null;
  const current = (): List => known ?? listSchema.parse({});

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

  const sshBlock = (computer: SshComputer, host: string, login: string) => [
    `Host ${host}`,
    `  HostName ${computer.host}`,
    ...(computer.login === "token" ? [`  User ${login}`, "  IdentityFile none"] : [
      ...(computer.user ? [`  User ${computer.user}`] : []),
      `  IdentityFile ${sshConfigPath(login)}`,
    ]),
    ...(computer.port ? [`  Port ${computer.port}`] : []),
    "  IdentitiesOnly yes",
    `  HostKeyAlias ${aliasOf(computer)}`,
    `  UserKnownHostsFile ${sshConfigPath(join(sshDir, "known_hosts"))}`,
    "  StrictHostKeyChecking accept-new",
    "",
  ].join("\n");

  function sshComputerFor(host: string, computers = current().computers): SshComputer | null {
    const chosen = auto.choices().get([...auto.choices().keys()].find((botId) => autoHostName(botId) === host) ?? "")?.computerId;
    const found = computers.find((computer) => aliasOf(computer) === host || computer.id === chosen);
    return found?.kind === "ssh" ? found : null;
  }

  async function sshLogin(host: string): Promise<SshLogin | null> {
    const computer = sshComputerFor(host) ?? (host.startsWith(COMPUTER_ALIAS_PREFIX) ? sshComputerFor(host, (await onHome.computerList()).computers) : null);
    if (!computer) return null;
    const secret = await onHome.computerSecret(computer.id);
    if (!secret) throw new Error(`${computer.name}'s key is not in the Vault.`);
    return computer.login === "token"
      ? { kind: "token", block: () => sshBlock(computer, host, secret) }
      : { kind: "key", privateKey: `${secret.replace(/\r\n/g, "\n").trim()}\n`, block: (keyFile) => sshBlock(computer, host, keyFile) };
  }

  function writeSshHosts(list: List): void {
    const autoBlocks = [...auto.choices()].map(([botId, choice]) =>
      list.computers.some((computer) => computer.id === choice.computerId && computer.kind === "e2b") ? e2b.hostBlock(choice.computerId, botId, autoHostName(botId)) : "");
    const config = join(sshDir, VPS_COMPUTERS_CONFIG);
    const text = e2b.hostBlocks(e2bIds(list)) + autoBlocks.join("");
    if (text) {
      mkdirSync(sshDir, { recursive: true, mode: 0o700 });
      writeFileAtomicIfChanged(config, text, { mode: 0o600 });
    } else if (existsSync(config)) rmSync(config);
  }

  const e2bIds = (list: List) => list.computers.filter((computer) => computer.kind === "e2b").map((computer) => computer.id);
  const e2b = createE2bComputers({
    dataDir: deps.dataDir,
    apiKey: async (computerId) => await onHome.computerSecret(computerId) ?? "",
    hostsChanged: () => writeSshHosts(current()),
  });
  const environmentId = loadEnvironmentId(deps.dataDir);
  const auto = createAutoComputer({
    file: join(deps.dataDir, "auto-computers.json"),
    computers: () => current().computers.map(wire),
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
    hostsChanged: () => writeSshHosts(current()),
  });
  const choice = createComputerChoice({ dataDir: deps.dataDir, computers: () => current().computers.map(wire) });
  serveSshLogins(sshLogin);
  serveComputerHosts({
    async wake(computerId, botId) {
      if (!e2bIds(current()).includes(computerId)) await apply();
      await e2b.wake(computerId, botId);
    },
    activity: (computerId, botId) => e2b.activity(computerId, botId),
    ownerHasComputers: () => current().computers.length > 0,
    settleAuto: (botId) => auto.settle(botId),
    autoActivity: (botId) => auto.activity(botId),
    threadComputerAlias: (botId, threadId) => choice.alias(botId, threadId),
    label(host, owner) {
      const computers = current().computers;
      const decided = owner?.kind === "auto" ? auto.choices().get(owner.botId)?.computerId : owner?.computerId;
      const named = computers.find((computer) => computer.id === decided || aliasOf(computer) === host);
      return named?.name ?? (owner?.kind === "auto" ? computers.find((computer) => computer.kind === "ssh")?.name ?? null : null);
    },
    inSshConfig(host) {
      const config = join(sshDir, VPS_COMPUTERS_CONFIG);
      return sshComputerFor(host) !== null || (existsSync(config) && readFileSync(config, "utf8").split("\n").includes(`Host ${host}`));
    },
  });

  for (const name of existsSync(sshDir) ? readdirSync(sshDir) : []) {
    if (name === "keys" || name.startsWith(ONCE_PREFIX)) rmSync(join(sshDir, name), { recursive: true, force: true });
  }

  let settling: Promise<void> | null = null;
  const sandboxPlan = (computerId: string, botId: string): SandboxPlan => {
    const bot = deps.store.bot(botId);
    if (!bot) return deps.movedAway(botId) ? "leave" : "remove";
    if (bot.movedTo) return "leave";
    const onCloud = bot.computer === undefined || bot.computer === "cloud";
    const onThisE2b = onCloud && (!bot.vpsAlias || bot.vpsAlias === aliasOf({ id: computerId, kind: "e2b" }));
    return onThisE2b || choice.chosenByThreadsOf(botId).has(computerId) ? "keep" : "pause";
  };

  async function apply(): Promise<void> {
    try {
      known = await onHome.computerList();
    } catch (error) {
      known = null;
      throw error;
    }
    const list = current();
    moveBotsOffRemoved(list);
    auto.keepOnly(new Set(deps.store.bots.map((bot) => bot.id)));
    writeSshHosts(list);
    settling ??= e2b.settleBots(sandboxPlan, e2bIds(list))
      .catch((error: unknown) => console.warn(`computers: ${(error as Error).message}`))
      .finally(() => { settling = null; });
  }
  const applied = () => apply().catch((error: unknown) => console.warn(`computers: ${(error as Error).message}`));

  const timer = setInterval(() => void applied(), APPLY_MS);
  timer.unref();
  void applied();

  const doc: SharedDoc = {
    name: "computers",
    stamp: () => JSON.stringify(load()),
    read: () => load(),
    write(value) {
      save(listSchema.parse(value));
      void applied();
    },
    merge(home, joining) {
      const [ours, theirs] = [listSchema.parse(home), listSchema.parse(joining)];
      const removed = [...new Map([...theirs.removed, ...ours.removed].map((one) => [one.id, one])).values()];
      const gone = new Set(removed.map((one) => one.id));
      const computers = [...new Map([...theirs.computers, ...ours.computers].map((one) => [one.id, one])).values()].filter((one) => !gone.has(one.id));
      return { computers, removed };
    },
    handToHome: { heldHere: () => existsSync(file), clearHere: () => rmSync(file, { force: true }) },
  };

  const routes: RouteHandler = async ({ req, res, path, method, json, readBody }) => {
    if (path === "/api/computers") {
      if (method === "GET") return json(res, 200, { computers: (await onHome.computerList()).computers.map(wire) });
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = newComputer.safeParse(await readBody(req, 64_000));
      if (!body.success) return json(res, 400, { error: "Send a name, an address and a key." });
      const made = body.data.kind === "e2b" ? e2bComputer(body.data) : sshComputer(body.data);
      if ("error" in made) return json(res, 400, { error: made.error });
      const { computer, password } = made;
      let { secret } = made;
      const taken = (await onHome.computerList()).computers.some((one) => one.name.toLowerCase() === computer.name.toLowerCase());
      if (taken) return json(res, 409, { error: `A computer named ${computer.name} is already added.` });
      if (password !== undefined && computer.kind === "ssh") {
        try {
          mkdirSync(sshDir, { recursive: true, mode: 0o700 });
          secret = await installKeyWithPassword({ host: computer.host, user: computer.user!, port: computer.port }, password, { alias: aliasOf(computer), knownHosts: join(sshDir, "known_hosts") });
        } catch (error) {
          return json(res, 400, { error: (error as Error).message });
        }
      }
      const added = await onHome.computerAdd(computer, secret, password ?? null);
      await applied();
      return json(res, added.status, added.body);
    }
    const match = /^\/api\/computers\/([a-f0-9]{12})$/.exec(path);
    if (!match) return PASS;
    if (method !== "DELETE") return json(res, 405, { error: "method not allowed" });
    const computer = (await onHome.computerList()).computers.find((one) => one.id === match[1]);
    if (!computer) return json(res, 404, { error: "No such computer." });
    if (computer.kind === "e2b") {
      try {
        await e2b.remove(computer.id);
      } catch (error) {
        return json(res, 502, { error: `${computer.name} is kept: its bots' sandboxes could not be removed from E2B (${(error as Error).message}).` });
      }
    }
    const removed = await onHome.computerRemove(computer.id);
    await applied();
    return json(res, removed.status, removed.body);
  };

  return { doc, routes, choice: choice.route, computerName: (computerId: string) => current().computers.find((one) => one.id === computerId)?.name,
    autoChoice: (botId: string) => auto.choices().get(botId), keepAutoChoice: auto.keep };
}
