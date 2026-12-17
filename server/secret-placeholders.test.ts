import { describe, expect, it } from "vitest";

import { HOME_OFFLINE, HomeOffline } from "./home/vault.ts";
import { PLACEHOLDER_TTL_MS, SecretPlaceholders, UNKNOWN_SECRET, type VaultSecret } from "./secret-placeholders.ts";

const MARKER = "FAKEPLACEHOLDERMARKER";
const VALUE = `fake-token-${MARKER}`;
const ATLAS = { botId: "atlas", threadId: "thread-1" };
const TOKEN: VaultSecret = { kind: "secret", label: "GITHUB_TOKEN" };

function vault(read: (secret: VaultSecret) => string | null = () => VALUE) {
  let now = 1_000_000;
  const placeholders = new SecretPlaceholders(async (_owner, secret) => read(secret), () => now);
  return { placeholders, later: (ms: number) => { now += ms; } };
}

describe("a Vault secret behind a placeholder", () => {
  it("is issued under its name with a made-up code, and swapped in wherever a string holds it", async () => {
    const { placeholders } = vault();
    const placeholder = placeholders.issue(ATLAS, TOKEN, "GITHUB_TOKEN");
    expect(placeholder).toMatch(/^⟦dusk:GITHUB_TOKEN:[0-9a-f]{16}⟧$/u);
    expect(placeholders.issue(ATLAS, TOKEN, "GITHUB_TOKEN")).not.toBe(placeholder);
    const resolved = await placeholders.resolve({ argv: ["gh", "api", "user"], env: { GH_TOKEN: placeholder, AUTH: `Bearer ${placeholder}` } }, ATLAS);
    expect(resolved).toEqual({ ok: true, value: { argv: ["gh", "api", "user"], env: { GH_TOKEN: VALUE, AUTH: `Bearer ${VALUE}` } }, used: [{ name: "GITHUB_TOKEN", value: VALUE, hidden: true }] });
  });

  it("names a login's field, and shows its username while hiding its password", async () => {
    const { placeholders } = vault((secret) => (secret.kind === "login" && secret.field === "username" ? "person@example.test" : VALUE));
    const login = (field: "username" | "password"): VaultSecret => ({ kind: "login", host: "signin.example.test", username: "person@example.test", field });
    const user = placeholders.issue(ATLAS, login("username"), "example.test login");
    const password = placeholders.issue(ATLAS, login("password"), "example.test login");
    expect(user).toMatch(/^⟦dusk:EXAMPLE_TEST_LOGIN_USERNAME:/u);
    expect(password).toMatch(/^⟦dusk:EXAMPLE_TEST_LOGIN_PASSWORD:/u);
    const resolved = await placeholders.resolve([user, password], ATLAS);
    expect(resolved.ok && resolved.value).toEqual(["person@example.test", VALUE]);
    expect(resolved.ok && resolved.used.map((one) => one.hidden)).toEqual([false, true]);
  });

  it("refuses one copied into another bot's or conversation's call, one past its hour, and one never issued", async () => {
    const { placeholders, later } = vault();
    const placeholder = placeholders.issue(ATLAS, TOKEN, "GITHUB_TOKEN");
    const refused = (result: Awaited<ReturnType<typeof placeholders.resolve>>) => !result.ok && result.error.includes(UNKNOWN_SECRET);
    expect(refused(await placeholders.resolve(placeholder, { botId: "hermes", threadId: "thread-1" }))).toBe(true);
    expect(refused(await placeholders.resolve(placeholder, { botId: "atlas", threadId: "thread-2" }))).toBe(true);
    expect(refused(await placeholders.resolve("⟦dusk:GITHUB_TOKEN:0123456789abcdef⟧", ATLAS))).toBe(true);
    expect(refused(await placeholders.resolve("⟦dusk:made up⟧", ATLAS))).toBe(true);
    later(PLACEHOLDER_TTL_MS - 1);
    expect((await placeholders.resolve(placeholder, ATLAS)).ok).toBe(true);
    later(1);
    expect(refused(await placeholders.resolve(placeholder, ATLAS))).toBe(true);
  });

  it("refuses a whole call when one of its placeholders is refused, so nothing is half swapped", async () => {
    const { placeholders } = vault();
    const good = placeholders.issue(ATLAS, TOKEN, "GITHUB_TOKEN");
    const result = await placeholders.resolve([good, "⟦dusk:OTHER:ffffffffffffffff⟧"], ATLAS);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(MARKER);
  });

  it("fails with Home is offline while the Vault can't be read", async () => {
    const { placeholders } = vault(() => { throw new HomeOffline(); });
    const result = await placeholders.resolve(placeholders.issue(ATLAS, TOKEN, "GITHUB_TOKEN"), ATLAS);
    expect(result).toEqual({ ok: false, error: HOME_OFFLINE });
    expect(HOME_OFFLINE).toContain("Home is offline");
  });

  it("refuses a placeholder outside where the call takes one", async () => {
    const { placeholders } = vault();
    const placeholder = placeholders.issue(ATLAS, TOKEN, "GITHUB_TOKEN");
    const result = await placeholders.resolve({ name: placeholder }, ATLAS, (path) => path[0] === "env");
    expect(!result.ok && result.error).toContain("can't go in name");
  });

  it("leaves ordinary text with dusk: or square brackets untouched", async () => {
    const { placeholders } = vault();
    const text = ["see dusk:notes", "[dusk:GITHUB_TOKEN:0123456789abcdef]", "a [b] ⟦c⟧ dusk:", "⟦dusk"];
    expect(await placeholders.resolve(text, ATLAS)).toEqual({ ok: true, value: text, used: [] });
  });

  it("reads the value at use, so a secret removed from the Vault since is refused", async () => {
    let saved: string | null = VALUE;
    const { placeholders } = vault(() => saved);
    const placeholder = placeholders.issue(ATLAS, TOKEN, "GITHUB_TOKEN");
    saved = null;
    const result = await placeholders.resolve(placeholder, ATLAS);
    expect(!result.ok && result.error).toContain("no longer saved");
  });
});
