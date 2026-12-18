import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

export const SERVER_DIR = dirname(fileURLToPath(new URL("../index.ts", import.meta.url)));
export const ROOT = join(SERVER_DIR, "..");
export const FAKE_CLAUDE_CLI = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
export const TEST_CAPABILITY_KEY = "index-fixture-internal-capability";

export async function mintTestCapability(
  baseUrl: string,
  botId: string,
  threadId: string,
  options: { kind?: "agents" | "connectors" | "computer"; skillAuthoring?: boolean; deliversSavedFiles?: boolean } = {},
): Promise<string> {
  const response = await fetch(`${baseUrl}/api/testing/internal-capability`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-dusk-test-capability": TEST_CAPABILITY_KEY,
    },
    body: JSON.stringify({
      botId,
      threadId,
      kind: options.kind ?? "agents",
      skillAuthoring: options.skillAuthoring ?? false,
      ...(options.deliversSavedFiles ? { deliversSavedFiles: true } : {}),
    }),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { token: string }).token;
}

export const chiefRoomRequest = async (baseUrl: string, token: string, route: "create-room" | "manage-room", body: unknown) => {
  const response = await fetch(`${baseUrl}/api/internal/${route}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
};

export const readJsonFileWhenReady = async <T = unknown>(file: string, timeout = 5_000): Promise<T> => {
  let parsed: unknown;
  await expect.poll(() => {
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
      return true;
    } catch {
      return false;
    }
  }, { timeout }).toBe(true);
  return parsed as T;
};
