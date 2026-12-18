import { describe, expect, it } from "vitest";

import { devicesText } from "./device-tools.ts";

const secondsAgo = (seconds: number) => new Date(Date.now() - seconds * 1_000).toISOString().replace(/\.\d+Z$/, "Z");

describe("devicesText", () => {
  it("says when a Device that is not online was last seen, in minutes, hours and days", () => {
    const device = (name: string, lastSeenAt: string) => ({ id: name, name, alwaysOn: false, online: false, self: false, lastSeenAt });
    const [minutes, hours, days] = [secondsAgo(7 * 60 + 30), secondsAgo(3 * 3_600 + 60), secondsAgo(3 * 86_400 + 60)];
    expect(devicesText([device("laptop-c", minutes), device("server-a", hours), device("desktop-e", days)], null)).toBe([
      `- laptop-c: offline (last seen ${minutes}, 7 min ago)`,
      `- server-a: offline (last seen ${hours}, 3 h ago)`,
      `- desktop-e: offline (last seen ${days}, 3 days ago)`,
    ].join("\n"));
  });
});
