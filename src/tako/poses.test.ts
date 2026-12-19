import { describe, expect, it } from "vitest";
import { MARK_STATES } from "../components/mascot-engine";
import { takoLookId } from "../../shared/tako-looks";
import { BRIDGE_SECONDS, TakoPlayer, bridged, poseAt, stillPose, takoMotion } from "./poses";

describe("tako looks", () => {
  it("draws an unknown or older body id as the plain tako", () => {
    expect(takoLookId("kit")).toBe("plain");
    expect(takoLookId(undefined)).toBe("plain");
    expect(takoLookId("top-hat")).toBe("top-hat");
  });
});

describe("tako motions", () => {
  it("gives every mark state a motion", () => {
    for (const state of MARK_STATES) expect(() => poseAt(takoMotion(state, true), 0.5), state).not.toThrow();
  });

  it("shows the thinking dots only live at the size they read at, and never in a still", () => {
    expect(takoMotion("thinking", true)).toBe("thinking");
    expect(takoMotion("loading", false)).toBe("pondering");
    expect(stillPose(takoMotion("computing", false)).dots).toBe(0);
  });

  it("closes the eyes where a motion changes their shape", () => {
    const before = poseAt("finished", 0.1), after = poseAt("finished", 0.2);
    expect(before.eye).not.toBe(after.eye);
    let switchAt = 0.1;
    while (poseAt("finished", switchAt).eye === before.eye) switchAt += 0.001;
    expect(poseAt("finished", switchAt).open).toBeLessThan(0.2);
  });
});

describe("tako bridges", () => {
  const from = stillPose("sad"), to = stillPose("happy");

  it("starts from the pose on screen and lands on the new one", () => {
    expect(bridged(from, to, 0).earRaiseL).toBeCloseTo(from.earRaiseL);
    expect(bridged(from, to, 1)).toEqual(to);
  });

  it("swaps the eye shape in a blink", () => {
    expect(bridged(from, to, 0.49).eye).toBe(from.eye);
    expect(bridged(from, to, 0.51).eye).toBe(to.eye);
    expect(bridged(from, to, 0.5).open).toBeCloseTo(0);
  });

  it("never jumps when a player changes state", () => {
    const player = new TakoPlayer("sad", 0);
    const shown = player.frame(1);
    player.play("excited", 1);
    const next = player.frame(1 + 1 / 60);
    expect(Math.abs(next.y - shown.y)).toBeLessThan(1);
    expect(Math.abs(next.earRaiseL - shown.earRaiseL)).toBeLessThan(3);
    expect(player.frame(1 + BRIDGE_SECONDS + 0.01).eye).toBe(poseAt("excited", BRIDGE_SECONDS + 0.01).eye);
  });
});
