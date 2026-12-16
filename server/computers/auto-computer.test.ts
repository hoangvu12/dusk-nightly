import { describe, expect, it } from "vitest";

import { vpsContainerName } from "../vps-computer.ts";
import { probeBox } from "./auto-computer.ts";

const GIB = 1024 ** 3;
const OURS = "environment-ours";

function docker(answers: { info: string | Error; awake?: Array<[name: string, environment: string]> }) {
  return async (args: string[]) => {
    const command = args.slice(2);
    if (command[0] === "info") {
      if (answers.info instanceof Error) throw answers.info;
      return { stdout: answers.info, stderr: "" };
    }
    if (command[0] === "ps") return { stdout: (answers.awake ?? []).map((row) => row.join("\t")).join("\n"), stderr: "" };
    throw new Error(`unexpected docker ${command.join(" ")}`);
  };
}

const others = (count: number, environment = "environment-elsewhere"): Array<[string, string]> =>
  Array.from({ length: count }, (_, index) => [`dusk-vps-other${index}-000000000000`, environment]);

describe("whether the owner's SSH box can take a bot's Desktop", () => {
  it("says the box is in a cooldown when it refuses connections for one", async () => {
    expect(await probeBox("box", "bot", OURS, docker({ info: new Error("Connection closed: box is in a cooldown for 40 more minutes") }))).toBe("cooldown");
  });

  it("says the box can't be reached when ssh or Docker fails", async () => {
    expect(await probeBox("box", "bot", OURS, docker({ info: new Error("ssh: connect to host box port 22: Connection refused") }))).toBe("unreachable");
  });

  it("says the box is full when its room is taken by desktops this server can't put to sleep", async () => {
    expect(await probeBox("box", "bot", OURS, docker({ info: String(8 * GIB), awake: others(3) }))).toBe("full");
  });

  it("finds room when a desktop is free, one of ours can sleep, or this bot's is already awake", async () => {
    expect(await probeBox("box", "bot", OURS, docker({ info: String(8 * GIB), awake: others(2) }))).toBeNull();
    expect(await probeBox("box", "bot", OURS, docker({ info: String(8 * GIB), awake: [...others(2), ["dusk-vps-mine-000000000000", OURS]] }))).toBeNull();
    expect(await probeBox("box", "bot", OURS, docker({ info: String(8 * GIB), awake: [...others(3), [vpsContainerName("bot"), "environment-elsewhere"]] }))).toBeNull();
    expect(await probeBox("box", "bot", OURS, docker({ info: "unknown", awake: others(9) })), "a box whose memory can't be read is left to decide").toBeNull();
  });
});
