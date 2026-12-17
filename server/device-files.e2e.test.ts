import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { runControlDusk } from "../scripts/control-dusk.ts";
import { FILE_MAX_BYTES } from "../shared/upload-limits.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";
import { buildZip } from "./testing/zip-fixture.ts";

const POLL = { timeout: 60_000, interval: 250 };
const MB = 1024 * 1024;
const KNOBS = ["FAKE_CLAUDE_TOOL_CALLS_FILE"] as const;
const SHEET_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

type Message = { id: string; parentId?: string | null; role: string; kind: string; text?: string; attachments?: Array<{ kind: string; path: string }> };

let linked: LinkedServers;
let desktopD: LinkedServer;
let serverA: LinkedServer;
let scratch: string;
let scout: { id: string; threadId: string };

const sha = (bytes: Buffer | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const toolCalls = () => join(scratch, "tool-calls.json");

function png(side: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = randomBytes((side * 3 + 1) * side);
  for (let row = 0; row < side; row++) rows[row * (side * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows, { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
}

function spreadsheet(bytes: number): Buffer {
  return buildZip([
    { name: "xl/workbook.xml", data: '<workbook><sheets><sheet name="Leads" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: "xl/worksheets/sheet1.xml", data: '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Kaveri Foods</t></is></c></row></sheetData>' },
    { name: "xl/media/padding.bin", data: randomBytes(bytes), method: 0 },
  ]);
}

async function api(server: LinkedServer, method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, ...(await res.json().catch(() => ({})) as object) };
}
const messages = async (server: LinkedServer): Promise<Message[]> => (await api(server, "GET", `/api/threads/${scout.threadId}/messages?limit=200`)).messages ?? [];
const listed = async (server: LinkedServer, id: string) => ((await api(server, "GET", "/api/bots?messages=0")).bots as Array<{ id: string; threadId: string }>).find((bot) => bot.id === id);

async function upload(server: LinkedServer, path: string, type: string, body: Buffer): Promise<{ status: number; path?: string; error?: string }> {
  const res = await fetch(`${server.url}${path}${path.includes("?") ? "&" : "?"}uploadId=${randomUUID()}`, { method: "POST", headers: { "content-type": type }, body });
  return { status: res.status, ...(await res.json() as object) };
}

async function sendAndWait(text: string, reply: (message: Message) => boolean): Promise<Message[]> {
  const before = (await messages(serverA)).length;
  expect((await api(desktopD, "POST", `/api/bots/${scout.id}/messages`, { text, threadId: scout.threadId })).status).toBeLessThan(300);
  return vi.waitFor(async () => {
    const after = (await messages(serverA)).slice(before);
    if (!after.some(reply)) throw new Error("the bot on server-a has not answered yet");
    return after;
  }, POLL);
}

async function read(server: LinkedServer, path: string, init: RequestInit = {}): Promise<{ status: number; bytes: Buffer; headers: Headers }> {
  const res = await fetch(`${server.url}${path}`, init);
  return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()), headers: res.headers };
}

function holdingBack(file: Buffer) {
  const uploadId = randomUUID();
  const cancelled = new AbortController();
  let sendRest!: () => void;
  const rest = new Promise<void>((resolve) => { sendRest = resolve; });
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(file.subarray(0, file.length / 2));
      await rest;
      controller.enqueue(file.subarray(file.length / 2));
      controller.close();
    },
  });
  const answer = fetch(`${desktopD.url}/api/files?name=more.xlsx&threadId=${scout.threadId}&uploadId=${uploadId}`, {
    method: "POST", headers: { "content-type": SHEET_TYPE }, body, duplex: "half", signal: cancelled.signal,
  } as RequestInit);
  return { uploadId, answer, sendRest, cancel: () => cancelled.abort() };
}

function onServerA(uploadId: string): number {
  const inbox = join(serverA.dataDir, "attachments");
  return readdirSync(inbox).filter((name) => name.startsWith(`.dusk-upload-${uploadId}-`)).reduce((bytes, name) => bytes + statSync(join(inbox, name)).size, 0);
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "dusk-device-files-"));
  const before = KNOBS.map((key) => process.env[key]);
  process.env.FAKE_CLAUDE_TOOL_CALLS_FILE = toolCalls();
  try {
    linked = await launchLinkedServers(["desktop-d", "server-a"]);
  } finally {
    KNOBS.forEach((key, index) => { if (before[index] === undefined) delete process.env[key]; else process.env[key] = before[index]; });
  }
  [desktopD, serverA] = linked.servers as [LinkedServer, LinkedServer];
  expect((await api(desktopD, "PUT", "/api/home", { home: desktopD.id })).status).toBe(200);
  const { id } = (await runControlDusk(["new-bot", "--name", "Scout", "--url", serverA.url]) as { bot: { id: string } }).bot;
  scout = { id, threadId: (await listed(serverA, id))!.threadId };
  await vi.waitFor(async () => { if (!await listed(desktopD, id)) throw new Error("desktop-d does not list Scout yet"); }, POLL);
}, 120_000);

afterAll(async () => {
  await linked?.close();
  await removeTempDir(scratch);
}, 60_000);

describe("files and pictures in a chat with a bot on another Device", () => {
  const picture = png(1300);
  const sheet = spreadsheet(80 * MB);
  let pictureThere = "";
  let sheetThere = "";
  let sentId = "";

  it("hands a 5 MB picture at send and an 80 MB file as it uploads to the bot there intact, and the bot's turn gets them", async () => {
    const image = await upload(desktopD, "/api/attachments", "image/png", picture);
    const file = await upload(desktopD, `/api/files?name=leads.xlsx&threadId=${scout.threadId}`, SHEET_TYPE, sheet);
    expect([image.status, file.status]).toEqual([201, 201]);
    expect([image.path!.startsWith(desktopD.dataDir), file.path!.startsWith(serverA.dataDir)]).toEqual([true, true]);
    const sent = await sendAndWait(`What is in these?\n<attached-image path="${image.path}" name="chart.png" />\n<attached-file path="${file.path}" name="leads.xlsx" />`,
      (message) => message.role === "bot");

    const asked = sent.find((message) => message.role === "user")!;
    sentId = asked.id;
    pictureThere = /<attached-image path="([^"]+)"/.exec(asked.text!)![1]!;
    sheetThere = /<attached-file path="([^"]+)"/.exec(asked.text!)![1]!;
    expect(pictureThere.startsWith(serverA.dataDir) && sheetThere.startsWith(serverA.dataDir)).toBe(true);
    expect(sha(readFileSync(pictureThere))).toBe(sha(picture));
    expect(sha(readFileSync(sheetThere))).toBe(sha(sheet));

    const content = JSON.parse(readFileSync(join(serverA.dataDir, "fake-claude-dump.json"), "utf8")).prompt.message.content as Array<{ type: string; text?: string; source?: { data: string } }>;
    const images = content.filter((block) => block.type === "image");
    expect(images.map((block) => sha(Buffer.from(block.source!.data, "base64")))).toEqual([sha(picture)]);
    expect(content.filter((block) => block.type === "text").map((block) => block.text).join("\n")).toContain(`<attached-file path="${sheetThere}" name="leads.xlsx" />`);
  }, 180_000);

  it("streams an upload for server-a's thread through desktop-d, so its first bytes are on server-a's disk before the rest is sent", async () => {
    const file = spreadsheet(16 * MB);
    const held = holdingBack(file);
    await vi.waitFor(() => { if (onServerA(held.uploadId) < file.length / 4) throw new Error("server-a has not got the first half yet"); }, POLL);
    held.sendRest();
    const saved = await (await held.answer).json() as { path: string };
    expect(saved.path.startsWith(serverA.dataDir)).toBe(true);
    expect(sha(readFileSync(saved.path))).toBe(sha(file));
  }, 120_000);

  it("deletes an upload taken off the message from server-a, where it went", async () => {
    const file = await upload(desktopD, `/api/files?name=dropped.xlsx&threadId=${scout.threadId}`, SHEET_TYPE, spreadsheet(MB));
    expect(file.path!.startsWith(serverA.dataDir)).toBe(true);
    const removed = await api(desktopD, "DELETE", `/api/attachments/${basename(file.path!)}?threadId=${scout.threadId}`);
    expect(removed.status).toBe(200);
    expect(existsSync(file.path!)).toBe(false);
  });

  it("leaves no partial file on server-a when an upload for its thread is cancelled midway", async () => {
    const file = spreadsheet(16 * MB);
    const held = holdingBack(file);
    await vi.waitFor(() => { if (onServerA(held.uploadId) < file.length / 4) throw new Error("server-a has not got the first half yet"); }, POLL);
    held.cancel();
    await held.answer.catch(() => undefined);
    await vi.waitFor(() => { if (onServerA(held.uploadId) > 0) throw new Error("server-a still has a partial file"); }, POLL);
    expect(readdirSync(join(serverA.dataDir, "attachments")).filter((name) => name.includes(held.uploadId))).toEqual([]);
  }, 120_000);

  it("refuses a 120 MB file with the message a local upload over the limit gets", async () => {
    const tooLarge = Buffer.alloc(120 * MB);
    const local = await upload(desktopD, "/api/files?name=big.xlsx", SHEET_TYPE, tooLarge);
    const forScout = await upload(desktopD, `/api/files?name=big.xlsx&threadId=${scout.threadId}`, SHEET_TYPE, tooLarge);
    expect(local).toEqual({ status: 413, error: `file exceeds ${FILE_MAX_BYTES} bytes` });
    expect(forScout).toEqual(local);
  }, 60_000);

  it("shows the picture sent there and one the bot posts from desktop-d, cached as a local picture is", async () => {
    const name = basename(pictureThere);
    const local = await read(serverA, `/api/attachments/${name}`);
    const forwarded = await read(desktopD, `/api/attachments/${name}`);
    expect(forwarded.status).toBe(200);
    expect(sha(forwarded.bytes)).toBe(sha(picture));
    for (const header of ["content-type", "cache-control", "etag", "vary"]) expect(forwarded.headers.get(header), header).toBe(local.headers.get(header));
    expect((await read(desktopD, `/api/attachments/${name}`, { headers: { "if-none-match": local.headers.get("etag")! } })).status).toBe(304);

    const posted = png(64);
    const cwd = JSON.parse(readFileSync(join(serverA.dataDir, "fake-claude-dump.json"), "utf8")).cwd as string;
    writeFileSync(join(cwd, "plot.png"), posted);
    writeFileSync(toolCalls(), JSON.stringify([{ name: "attach_file", server: "agents", input: { path: join(cwd, "plot.png") } }]));
    let reply: Message[];
    try {
      reply = await sendAndWait("Plot it", (message) => message.role === "bot" && Boolean(message.attachments?.some((attachment) => attachment.kind === "image")));
    } finally {
      writeFileSync(toolCalls(), "[]");
    }
    const postedThere = reply.flatMap((message) => message.attachments ?? []).find((attachment) => attachment.kind === "image")!.path;
    const shown = await read(desktopD, `/api/attachments/${basename(postedThere)}`);
    expect(shown.status).toBe(200);
    expect(sha(shown.bytes)).toBe(sha(posted));
  }, 120_000);

  it("downloads the attached file from desktop-d with its bytes", async () => {
    const download = await read(desktopD, `/api/threads/${scout.threadId}/messages/${sentId}/file`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: sheetThere }),
    });
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain("leads.xlsx");
    expect(sha(download.bytes)).toBe(sha(sheet));
  }, 120_000);

  it("has no picture to show while server-a is stopped, and shows it again once it is back", async () => {
    const name = basename(pictureThere);
    await serverA.stop();
    try {
      expect((await read(desktopD, `/api/attachments/${name}`)).status).toBe(404);
    } finally {
      await serverA.start();
    }
    await expect.poll(async () => {
      const shown = await read(desktopD, `/api/attachments/${name}`);
      return shown.status === 200 ? sha(shown.bytes) : shown.status;
    }, POLL).toBe(sha(picture));
  }, 120_000);
});
