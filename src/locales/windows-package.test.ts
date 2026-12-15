import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { localeChoices } from "./index";

const builder = parse(readFileSync(new URL("../../build/electron-builder.yml", import.meta.url), "utf8"));
const CHROMIUM_PACK: Record<string, string> = { en: "en-us", zh: "zh-cn" };

describe("the Windows package's Chromium locales", () => {
  const kept: string[] = builder.win.electronLanguages.map((language: string) => language.toLowerCase());

  it.each(localeChoices.map(({ code }) => code))("keeps the pack for %s", (code) => {
    expect(kept).toContain(CHROMIUM_PACK[code] ?? code);
  });
});
