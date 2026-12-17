import { describe, expect, it, vi } from "vitest";

import type { Message } from "@/state/store";
import { keyInSend, maskKey, offerToSecretCard, openSecretCard, suggestedName, takeOfferedSecret, watchOfferedSecrets } from "./composer-secret";

const KEY = "sk-ant-ZZtestFAKE0123456789";
const card = (id: string, secret: Partial<NonNullable<Message["secret"]>> = {}): Message =>
  ({ id, role: "assistant", text: "", secret: { target: "customSecret", label: "Stripe secret key", description: "", ...secret } }) as unknown as Message;

describe("keyInSend", () => {
  it("finds a key in the words and the open Secrets card it belongs in", () => {
    expect(keyInSend(`here is the key ${KEY}`, [card("old", { superseded: true }), card("open")])).toEqual({ key: KEY, cardId: "open" });
  });

  it("finds the key with no card open, and nothing in ordinary words", () => {
    expect(keyInSend(KEY, [])).toEqual({ key: KEY, cardId: null });
    expect(keyInSend(KEY, [card("done", { provided: true }), card("gone", { stopped: true })])?.cardId).toBeNull();
    expect(keyInSend("my api key is in Settings", [card("open")])).toBeNull();
  });
});

describe("openSecretCard", () => {
  it("skips replaced, stopped and answered cards", () => {
    expect(openSecretCard([card("a"), card("b", { superseded: true })])?.id).toBe("a");
    expect(openSecretCard(undefined)).toBeNull();
  });
});

describe("keyInSend past keys the person chose to send as they are", () => {
  it("finds the next key, and none once each is chosen", () => {
    const other = "ghp_FAKEFAKEFAKEFAKEFAKE0123";
    expect(keyInSend(`${KEY} ${other}`, [], new Set([KEY]))?.key).toBe(other);
    expect(keyInSend(`${KEY} ${other}`, [], new Set([KEY, other]))).toBeNull();
  });
});

describe("the Vault dialog's key and name", () => {
  it("shows a key's first few and last four characters, and a private key only by its header", () => {
    expect(maskKey("ghp_FAKEFAKEFAKEFAKEFAKEFAKEFAKE1234abcd")).toBe("ghp_FAKE••••abcd");
    expect(maskKey("AKIAFAKEFAKEFAKE1234")).toBe("AKIAF••••1234");
    expect(maskKey("-----BEGIN OPENSSH PRIVATE KEY-----\nFAKE\n-----END OPENSSH PRIVATE KEY-----")).toBe("-----BEGIN OPENSSH PRIVATE KEY----- ••••");
  });

  it("suggests the name a key goes by, numbered when the message already names one stored under it", () => {
    expect(suggestedName("ghp_FAKEFAKEFAKEFAKEFAKE0123", "")).toBe("GITHUB_TOKEN");
    expect(suggestedName("sk-or-v1-FAKEFAKEFAKEFAKE0123", "a [OPENROUTER_API_KEY](duskbot://vault/OPENROUTER_API_KEY) and")).toBe("OPENROUTER_API_KEY_2");
    expect(suggestedName(KEY, "")).toBe("ANTHROPIC_API_KEY");
  });
});

describe("offering a value to a Secrets card", () => {
  it("tells the cards and hands the value over once", () => {
    const watch = vi.fn();
    const stop = watchOfferedSecrets(watch);
    offerToSecretCard("card-1", KEY);
    expect(watch).toHaveBeenCalledOnce();
    expect(takeOfferedSecret("card-2")).toBeUndefined();
    expect(takeOfferedSecret("card-1")).toBe(KEY);
    expect(takeOfferedSecret("card-1")).toBeUndefined();
    stop();
  });
});
