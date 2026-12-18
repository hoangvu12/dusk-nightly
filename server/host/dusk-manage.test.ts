import { describe, expect, it } from "vitest";

import { DUSK_MANAGE_PATH } from "../drivers/agents-manage-tool.ts";
import { createDuskManage } from "./dusk-manage.ts";

async function call(body: unknown) {
  let answer: { status: number; body: Record<string, string> } | undefined;
  await createDuskManage({ config: () => ({ language: "en", apiKey: "secret-key" }) }).internal({ method: "POST", path: DUSK_MANAGE_PATH, res: {} as never, readBody: async () => body,
    json: ((_res: unknown, status: number, out: Record<string, string>) => { answer = { status, body: out }; }) as never });
  return answer!;
}

describe("manage_dusk", () => {
  it("reads the app's settings, never a key", async () => {
    const got = await call({});
    expect(got.status).toBe(200);
    expect(got.body.text).toContain("language: \"en\"");
    expect(got.body.text).not.toContain("secret-key");
  });

  it("sends a bot's settings to get_bot", async () => {
    expect(await call({ bot: "quill" })).toEqual({ status: 400, body: { error: "manage_dusk takes nothing; read a bot's settings with get_bot." } });
  });
});
