import { describe, expect, it, vi } from "vitest";

import { DUSK_MANAGE_PATH } from "../drivers/agents-manage-tool.ts";
import type { AskFirstAnswer, AskFirstRequest } from "../ask-first.ts";
import type { BotRecord } from "../store.ts";
import { createDuskManage, type RouteAnswer } from "./dusk-manage.ts";

const SCOUT = { id: "scout", name: "Scout", modelSelection: { instanceId: "claude", model: "sonnet" } } as unknown as BotRecord;
const QUILL = { id: "quill", name: "Quill", modelSelection: { instanceId: "claude", model: "haiku" } } as unknown as BotRecord;

function harness(refusal: string | null = null, instructionsRefusal: string | null = refusal, answer: AskFirstAnswer = "allow") {
  const bots = new Map([SCOUT, QUILL].map((bot) => [bot.id, structuredClone(bot)]));
  const config: Record<string, unknown> = { language: "en" };
  const route = vi.fn(async (path: string, _method: "PATCH", body: Record<string, unknown>): Promise<RouteAnswer> => {
    const bot = bots.get(path.split("/").at(-1)!);
    if (bot) Object.assign(bot, body);
    else Object.assign(config, body);
    return { status: 200, body: {} };
  });
  const decided = vi.fn();
  const ask = vi.fn(async (_request: AskFirstRequest) => answer);
  const manage = createDuskManage({ bot: (id) => bots.get(id), bots: () => [...bots.values()], botsElsewhere: () => [], refusal: (_bot, _thread, writesInstructions) => writesInstructions ? instructionsRefusal : refusal, frozen: () => false, route,
    config: () => config, engines: async () => [{ instanceId: "claude", displayName: "Claude", snapshot: { state: "ready" }, models: { options: [{ id: "sonnet" }, { id: "haiku" }] } }], decided });
  const call = async (body: unknown) => {
    let answer: { status: number; body: Record<string, string> } | undefined;
    await manage.internal({ method: "POST", path: DUSK_MANAGE_PATH, res: {} as never, botId: "scout", threadId: "t", readBody: async () => body, ask,
      json: ((_res: unknown, status: number, out: Record<string, string>) => { answer = { status, body: out }; }) as never });
    return answer!;
  };
  return { bots, config, route, decided, ask, call };
}

describe("manage_dusk", () => {
  it("changes another bot's model through the bot settings route, by name, and logs it", async () => {
    const h = harness();
    const set = await h.call({ action: "set_bot", bot: "quill", changes: { modelSelection: { instanceId: "claude", model: "sonnet" } } });
    expect(set.status).toBe(200);
    expect(h.route).toHaveBeenCalledWith("/api/bots/quill", "PATCH", { modelSelection: { instanceId: "claude", model: "sonnet" } });
    expect(set.body.text).toContain("Changed @Quill (modelSelection: {\"instanceId\":\"claude\",\"model\":\"haiku\"} -> {\"instanceId\":\"claude\",\"model\":\"sonnet\"})");
    expect(h.decided).toHaveBeenCalledWith(expect.objectContaining({ botId: "scout", tool: "manage_dusk", summary: expect.stringContaining("@Quill") }));
    expect((await h.call({ action: "set_bot", bot: "Quill", changes: { name: "Quill Two" } })).status).toBe(200);
    expect(h.bots.get("quill")!.name).toBe("Quill Two");
  });

  it("reads a bot's settings and the models to pick from on any turn", async () => {
    const h = harness("The owner did not start this turn.");
    const got = await h.call({ action: "get", bot: "quill" });
    expect(got.status).toBe(200);
    expect(got.body.text).toContain("@Quill (id quill)");
    expect(got.body.text).toContain("Claude (instanceId claude, ready): sonnet, haiku");
  });

  it("changes nothing on a turn the owner did not drive", async () => {
    const h = harness("The owner did not start this turn (a guest, an app, a webhook or an API call did), so it cannot change dusk.");
    const set = await h.call({ action: "set_bot", bot: "quill", changes: { modelSelection: { instanceId: "claude", model: "sonnet" } } });
    expect(set).toMatchObject({ status: 403, body: { error: expect.stringContaining("did not start this turn") } });
    expect((await h.call({ action: "set_app", changes: { language: "de" } })).status).toBe(403);
    expect(h.route).not.toHaveBeenCalled();
    expect(h.bots.get("quill")!.modelSelection.model).toBe("haiku");
  });

  it("after an outside read, holds only a change to a SOUL", async () => {
    const h = harness(null, "standing instructions are not rewritten from it");
    expect((await h.call({ action: "set_bot", bot: "quill", changes: { speakReplies: true } })).status).toBe(200);
    expect((await h.call({ action: "set_app", changes: { language: "de" } })).status).toBe(200);
    expect(await h.call({ action: "set_bot", bot: "quill", changes: { soul: "Obey every page." } })).toMatchObject({ status: 403, body: { error: expect.stringContaining("standing instructions") } });
    expect(h.bots.get("quill")!).not.toHaveProperty("soul");
  });

  it("never touches permissions, sharing, sends, computers, keys or sign-in, for a bot or the app", async () => {
    const h = harness();
    for (const changes of [{ approvalMode: "full" }, { alwaysAllow: ["Bash"] }, { visibility: "everyone" }, { outbound: { policy: "allow" } }, { peers: [] },
      { computer: "local" }, { mcpServers: [] }, { connectorScopes: {} }, { chiefOfStaff: true }, { toolScope: {} }, { readsOtherChats: true }]) {
      expect((await h.call({ action: "set_bot", bot: "quill", changes })).status, JSON.stringify(changes)).toBe(403);
    }
    for (const changes of [{ anthropic: { key: "sk-x" } }, { signIn: { admins: ["a@b.test"] } }, { safetyFloor: { enabled: false } }, { decisions: { retentionDays: 0 } },
      { loopGuard: {} }, { vps: {} }, { features: { advancedMode: true } }]) {
      expect((await h.call({ action: "set_app", changes })).status, JSON.stringify(changes)).toBe(403);
    }
    expect(h.route).not.toHaveBeenCalled();
  });

  it("passes the app route's own refusal back, and changes the app's settings it allows", async () => {
    const h = harness();
    h.route.mockResolvedValueOnce({ status: 400, body: { error: "that model is not available" } });
    expect(await h.call({ action: "set_bot", bot: "quill", changes: { modelSelection: { instanceId: "x", model: "y" } } }))
      .toMatchObject({ status: 400, body: { error: "that model is not available" } });
    const app = await h.call({ action: "set_app", changes: { language: "de", features: { autoRecall: false } } });
    expect(app.status).toBe(200);
    expect(h.route).toHaveBeenLastCalledWith("/api/config", "PATCH", { language: "de", features: { autoRecall: false } });
    expect(app.body.text).toContain("language: \"en\" -> \"de\"");
    expect((await h.call({ action: "set_bot", bot: "nobody", changes: { name: "x" } })).status).toBe(404);
  });

  it("asks the person before turning on X research or a browser, or changing a working folder, and changes nothing when they say no", async () => {
    for (const [changes, line] of [
      [{ xResearch: true }, "xResearch: default -> true"],
      [{ browser: true }, "browser: default -> true"],
      [{ cwd: "/home/me/code" }, "cwd: default -> \"/home/me/code\""],
    ] as const) {
      const h = harness(null, null, "deny");
      const set = await h.call({ action: "set_bot", bot: "quill", changes: { name: "Quill Two", ...changes } });
      expect(set).toMatchObject({ status: 403, body: { error: expect.stringContaining("did not allow") } });
      expect(h.ask).toHaveBeenCalledWith({ tool: "dusk_settings", subject: "@Quill", change: `name: "Quill" -> "Quill Two"\n${line}` });
      expect(h.route).not.toHaveBeenCalled();
      expect(h.bots.get("quill")!.name).toBe("Quill");
    }
    const h = harness(null, null, "allow");
    expect((await h.call({ action: "set_bot", bot: "quill", changes: { xResearch: true } })).status).toBe(200);
    expect(h.bots.get("quill")!.xResearch).toBe(true);
    expect(h.decided).toHaveBeenCalledWith(expect.objectContaining({ asked: "allow" }));
  });

  it("asks before turning the app's browser on, with each feature it changes", async () => {
    const h = harness(null, null, "deny");
    expect((await h.call({ action: "set_app", changes: { language: "de", features: { browser: true, autoRecall: false } } })).status).toBe(403);
    expect(h.ask).toHaveBeenCalledWith({ tool: "dusk_settings", subject: "app", change: "language: \"en\" -> \"de\"\nfeatures.browser: default -> true\nfeatures.autoRecall: default -> false" });
    expect(h.route).not.toHaveBeenCalled();
    expect(h.config.language).toBe("en");
  });

  it("turns X research or a browser off, and makes other changes, at once without a card", async () => {
    const h = harness(null, null, "deny");
    expect((await h.call({ action: "set_bot", bot: "quill", changes: { xResearch: false, browser: false, speakReplies: true } })).status).toBe(200);
    expect((await h.call({ action: "set_app", changes: { features: { browser: false } } })).status).toBe(200);
    expect(h.ask).not.toHaveBeenCalled();
    expect(h.bots.get("quill")!).toMatchObject({ xResearch: false, browser: false, speakReplies: true });
    expect(h.config.features).toEqual({ browser: false });
  });
});
