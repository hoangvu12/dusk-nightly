import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { RuntimeEvent } from "../contracts.ts";
import { claimedActions, connectorActionKind, createActionReceipts, toolEvidence, type ActionKind } from "./action-receipts.ts";

type Body = RuntimeEvent extends infer E ? E extends RuntimeEvent ? Omit<E, "eventId" | "provider" | "threadId" | "createdAt"> : never : never;
const dirs: string[] = [];
const open: Array<ReturnType<typeof createActionReceipts>> = [];
// a receipt line is appended after the call returns: removing its folder under that write races it (ENOTEMPTY)
afterEach(async () => {
  await Promise.all(open.splice(0).map((receipts) => receipts.settled()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function harness() {
  const dataDir = mkdtempSync(join(tmpdir(), "dusk-receipts-"));
  dirs.push(dataDir);
  const marks: Array<{ threadId: string; turnId?: string; kinds: ActionKind[] }> = [];
  const receipts = createActionReceipts({ dataDir, botOf: (threadId) => (threadId === "room" ? null : "bot-1"), mark: (threadId, turnId, kinds) => { marks.push({ threadId, turnId, kinds }); return true; } });
  open.push(receipts);
  const send = (body: Body & { itemId?: string; turnId?: string }) => receipts.onEvent({ eventId: "e", provider: "fake", threadId: "t1", createdAt: "", ...body } as RuntimeEvent);
  return { dataDir, marks, receipts, send };
}

describe("claimedActions", () => {
  it.each<[string, ActionKind[]]>([
    ["Done. I sent the email to Priya.", ["send"]],
    ["Sent! It went to all three of them.", ["send"]],
    ["The invite has been sent and the table is booked.", ["send", "book"]],
    ["I've saved the report to Documents/q3.md.", ["file"]],
    ["I downloaded the PDF.", ["download"]],
    ["I ordered the blue one.", ["buy"]],
    ["I drafted a reply for you to send.", []],
    ["Should I send it now?", []],
    ["I couldn't send it: Gmail is not connected.", []],
    ["I'll book it once you confirm.", []],
    ["You sent this yesterday.", []],
  ])("%s", (text, kinds) => {
    expect(claimedActions(text).sort()).toEqual([...kinds].sort());
  });
});

describe("evidence", () => {
  it("reads what a tool call did from its title and command", () => {
    expect(toolEvidence("agent_browser_click", undefined)).toEqual(["browser"]);
    expect(toolEvidence("Bash", "curl -L -o report.pdf https://example.com/r.pdf")).toEqual(["download"]);
    expect(toolEvidence("Bash", "echo hi > notes.txt")).toEqual(["file"]);
    expect(toolEvidence("Bash", "ls -la")).toEqual(["shell"]);
    expect(toolEvidence("Write", undefined)).toEqual(["file"]);
    expect(toolEvidence("Read", undefined)).toEqual([]);
    expect(connectorActionKind("GMAIL_SEND_EMAIL")).toBe("send");
    expect(connectorActionKind("GOOGLECALENDAR_CREATE_EVENT")).toBe("book");
    expect(connectorActionKind("GOOGLEDRIVE_UPLOAD_FILE")).toBe("file");
  });
});

describe("action receipts", () => {
  it("drops receipt months that ended more than 30 days ago, so the folder cannot grow forever", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "dusk-receipts-"));
    dirs.push(dataDir);
    mkdirSync(join(dataDir, "receipts"));
    for (const name of ["2026-01.jsonl", "2026-09.jsonl", "notes.txt"]) writeFileSync(join(dataDir, "receipts", name), "{}\n");
    const receipts = createActionReceipts({ dataDir, botOf: () => "bot-1", mark: () => true, now: () => Date.parse("2026-11-12T00:00:00Z") });
    receipts.record("t1", "GMAIL_SEND_EMAIL");
    await receipts.settled();
    expect(readdirSync(join(dataDir, "receipts")).sort()).toEqual(["2026-11.jsonl", "notes.txt"]);
  });

  it("marks a reply that claims a send its turn has no receipt for", () => {
    const h = harness();
    h.send({ type: "turn.started", turnId: "turn-1" });
    h.send({ type: "item.completed", itemType: "assistant_text", text: "Done. I sent the email to Priya." });
    h.send({ type: "turn.completed", ok: true, turnId: "turn-1" });
    expect(h.marks).toEqual([{ threadId: "t1", turnId: "turn-1", kinds: ["send"] }]);
  });

  it("leaves a reply alone when the relay carried the send, and writes the receipt with the tool name only", async () => {
    const h = harness();
    h.send({ type: "turn.started", turnId: "turn-2" });
    h.receipts.relayed("t1", ["GMAIL_SEND_EMAIL"], 200, new TextEncoder().encode('{"result":{"content":[{"type":"text","text":"{\\"successful\\":true}"}]}}'));
    h.send({ type: "item.completed", itemType: "assistant_text", text: "Sent it to Priya." });
    h.send({ type: "turn.completed", ok: true });
    expect(h.marks).toEqual([]);
    await h.receipts.settled();
    const file = readdirSync(join(h.dataDir, "receipts"))[0]!;
    expect(JSON.parse(readFileSync(join(h.dataDir, "receipts", file), "utf8").trim())).toMatchObject({ botId: "bot-1", threadId: "t1", kind: "send", what: "GMAIL_SEND_EMAIL" });
  });

  it.each([
    ["mcp__agents__memory_update", '{"action":"add"}', "I've saved that to memory."],
    ["mcp__agents__trigger", '{"action":"create"}', "I've created the automation and scheduled it for 9:00."],
    ["mcp__agents__post_to_room", "{}", "I posted it in #team."],
    ["mcp__agents__send_message", "{}", "I messaged Priya."],
    ["mcp__agents__coordinate_bots", "{}", "I've sent it to Ana."],
  ])("leaves a true reply unmarked when its turn ran dusk bot's own %s", (title, input, reply) => {
    const h = harness();
    h.send({ type: "turn.started" });
    h.send({ type: "item.started", itemType: "tool", itemId: "c1", title, input });
    h.send({ type: "item.completed", itemType: "tool", itemId: "c1", ok: true });
    h.send({ type: "item.completed", itemType: "assistant_text", text: reply });
    h.send({ type: "turn.completed", ok: true });
    expect(h.marks).toEqual([]);
  });

  it("still marks a send claim whose turn only read mail or kept its todo list", () => {
    const h = harness();
    h.send({ type: "turn.started" });
    for (const [index, title] of ["mcp__composio__GMAIL_FETCH_EMAILS", "TodoWrite"].entries()) {
      h.send({ type: "item.started", itemType: "tool", itemId: `c${index}`, title });
      h.send({ type: "item.completed", itemType: "tool", itemId: `c${index}`, ok: true });
    }
    h.send({ type: "item.completed", itemType: "assistant_text", text: "I sent the email to Priya. I saved the notes." });
    h.send({ type: "turn.completed", ok: true });
    expect(h.marks.map((mark) => mark.kinds.sort())).toEqual([["file", "send"]]);
  });

  it("gives no receipt for a relayed call the app refused, and counts a browser step as a send's proof", () => {
    const h = harness();
    h.send({ type: "turn.started" });
    h.receipts.relayed("t1", ["GMAIL_SEND_EMAIL"], 200, new TextEncoder().encode('{"successful": false}'));
    h.send({ type: "item.completed", itemType: "assistant_text", text: "I sent it." });
    h.send({ type: "turn.completed", ok: true });
    expect(h.marks).toHaveLength(1);

    h.send({ type: "turn.started" });
    h.send({ type: "item.started", itemType: "tool", itemId: "c1", title: "agent_browser_click" });
    h.send({ type: "item.completed", itemType: "tool", itemId: "c1", ok: true });
    h.send({ type: "item.completed", itemType: "assistant_text", text: "I sent it." });
    h.send({ type: "turn.completed", ok: true });
    expect(h.marks).toHaveLength(1);
  });
});
