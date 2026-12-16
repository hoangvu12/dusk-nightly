import { describe, expect, it } from "vitest";

import { DUSK_MANAGE_PATH } from "../drivers/agents-manage-tool.ts";
import type { BotRecord } from "../store.ts";
import { createDuskManage } from "./dusk-manage.ts";

const SCOUT = { id: "scout", name: "Scout", modelSelection: { instanceId: "claude", model: "sonnet" } } as unknown as BotRecord;
const QUILL = { id: "quill", name: "Quill", modelSelection: { instanceId: "claude", model: "haiku" } } as unknown as BotRecord;

function harness() {
  const bots = new Map([SCOUT, QUILL].map((bot) => [bot.id, bot]));
  const manage = createDuskManage({ bot: (id) => bots.get(id), bots: () => [...bots.values()], botsElsewhere: () => [], readAsOwner: async () => ({ status: 404, body: {} }),
    config: () => ({ language: "en" }), engines: async () => [{ instanceId: "claude", displayName: "Claude", snapshot: { state: "ready" }, models: { options: [{ id: "sonnet" }, { id: "haiku" }] } }] });
  return async (body: unknown) => {
    let answer: { status: number; body: Record<string, string> } | undefined;
    await manage.internal({ method: "POST", path: DUSK_MANAGE_PATH, res: {} as never, botId: "scout", readBody: async () => body,
      json: ((_res: unknown, status: number, out: Record<string, string>) => { answer = { status, body: out }; }) as never });
    return answer!;
  };
}

describe("manage_dusk", () => {
  it("reads a bot's settings and the models to pick from, by name", async () => {
    const got = await harness()({ bot: "quill" });
    expect(got.status).toBe(200);
    expect(got.body.text).toContain("@Quill (id quill)");
    expect(got.body.text).toContain("modelSelection: {\"instanceId\":\"claude\",\"model\":\"haiku\"}");
    expect(got.body.text).toContain("Claude (instanceId claude, ready): sonnet, haiku");
  });

  it("reads the app's settings with its own, and says when a bot isn't there", async () => {
    const call = harness();
    expect((await call({})).body.text).toContain("language: \"en\"");
    expect((await call({ bot: "nobody" })).status).toBe(404);
  });
});
