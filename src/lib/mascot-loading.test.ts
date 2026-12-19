import { describe, expect, it } from "vitest";
import en from "@/locales/en.json";
import { PICKER_COLORS } from "./mascot";
import { LOADING_MOODS, loadingFace, loadingLineAt, pickLoadingLook } from "./mascot-loading";

describe("the loading mascot", () => {
  it("never wears the colour the last launch wore", () => {
    for (let i = 0; i < PICKER_COLORS.length; i++) {
      const random = () => i / PICKER_COLORS.length;
      expect(pickLoadingLook("blue", random).color).not.toBe("blue");
    }
    expect(PICKER_COLORS).toContain(pickLoadingLook(null, () => 0.999).color);
    expect(LOADING_MOODS).toContain(pickLoadingLook(null, () => 0.5).mood);
  });

  it("keeps its mood, then naps and wakes once the wait runs long", () => {
    expect(loadingFace(0, "thinking", null)).toBe("thinking");
    expect(loadingFace(8000, "thinking", null)).toBe("thinking");
    expect(loadingFace(9500, "thinking", null)).toBe("sleeping");
    expect(loadingFace(12000, "thinking", null)).toBe("waking");
    expect(loadingFace(14000, "thinking", null)).toBe("thinking");
    expect(loadingFace(29500, "thinking", null)).toBe("sleeping");
  });

  it("naps first when the computer is still starting", () => {
    expect(loadingFace(1500, "searching", 1200)).toBe("sleeping");
    expect(loadingFace(4000, "searching", 1200)).toBe("waking");
    expect(loadingFace(6000, "searching", 1200)).toBe("searching");
  });

  it("says Loading first, then short playful lines, never anything about a cloud waking", () => {
    expect(loadingLineAt(0, "searching")).toBe("loading.line.loading");
    expect(loadingLineAt(2500, "searching")).toBe("loading.line.warmingUp");
    expect(loadingLineAt(3000, "sleeping")).toBe("loading.line.stretching");
    const said = new Set<string>();
    for (let at = 0; at < 60_000; at += 500) said.add(en[loadingLineAt(at, loadingFace(at, "waiting", null))]);
    expect(said.size).toBeGreaterThan(4);
    for (const line of said) expect(line).not.toMatch(/cloud|server|connect|\u2014/i);
  });
});
