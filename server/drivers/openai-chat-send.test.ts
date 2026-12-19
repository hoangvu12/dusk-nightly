import { randomUUID } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, it } from "vitest";

import type { SendTurnInput } from "../contracts.ts";
import { recordEvents } from "../testing/events.ts";
import { SEND_MESSAGE_PATH } from "./agents-send-message-tool.ts";
import { OpenAICompatDriver } from "./openai-compat.ts";

interface ChatRequest {
  messages: Array<{ role: string; content: unknown; tool_call_id?: string }>;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const send = (response: ServerResponse, id: string, text: string, endTurn: boolean) => {
  const call = { index: 0, id, type: "function", function: { name: "agents_send_message", arguments: JSON.stringify({ text, end_turn: endTurn }) } };
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: null, tool_calls: [call] }, finish_reason: "tool_calls" }] })}\n\n`);
  response.end("data: [DONE]\n\n");
};

it("ends an API turn on a send with end_turn: true, asking the provider nothing more", async () => {
  const requests: ChatRequest[] = [];
  const posted: unknown[] = [];
  const server = createServer(async (request, response) => {
    if (request.url === "/v1/models") {
      response.setHeader("content-type", "application/json");
      response.end('{"data":[]}');
      return;
    }
    if (request.method !== "POST") { response.writeHead(404); response.end(); return; }
    let data = "";
    for await (const part of request) data += part.toString();
    if (request.url === SEND_MESSAGE_PATH) {
      posted.push(JSON.parse(data));
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ text: "Sent." }));
      return;
    }
    if (request.url !== "/v1/chat/completions") {
      response.setHeader("content-type", "application/json");
      response.end("{}");
      return;
    }
    requests.push(JSON.parse(data) as ChatRequest);
    if (requests.length === 1) return send(response, "send-ack", "Checking the backup.", false);
    if (requests.length === 2) return send(response, "send-answer", "It's 4.2 GB.", true);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Anything else?" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("the provider did not bind TCP");
  const origin = `http://127.0.0.1:${address.port}`;
  const instance = await OpenAICompatDriver.create({
    instanceId: randomUUID(), displayName: "Send fixture", enabled: true,
    config: { url: `${origin}/v1`, apiKeyEnv: "FIXTURE_CHAT_KEY" },
    environment: { FIXTURE_CHAT_KEY: "fixture-key" },
  });
  const recorder = recordEvents(instance.adapter);
  cleanups.push(async () => {
    recorder.stop();
    await instance.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const agents: NonNullable<SendTurnInput["integrations"]>["agents"] = {
    command: process.execPath,
    args: [join(dirname(fileURLToPath(import.meta.url)), "agents-proxy.ts")],
    env: { DUSK_HARNESS_URL: origin, DUSK_BOT_ID: "bot-chat", DUSK_THREAD_ID: "thread-chat", DUSK_COMMS_TOKEN: "fixture-token", DUSK_TURN_DEPTH: "0" },
  };

  await instance.adapter.sendTurn({ threadId: randomUUID(), text: "How big is the backup?", model: "fixture-model", integrations: { agents } });
  const completed = await recorder.until((event) => event.type === "turn.completed", 20_000);

  expect(completed).toMatchObject({ ok: true });
  expect(posted).toEqual([{ text: "Checking the backup.", end_turn: false }, { text: "It's 4.2 GB.", end_turn: true }]);
  expect(requests).toHaveLength(2);
  expect(requests[1]!.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "send-ack" });
}, 30_000);
