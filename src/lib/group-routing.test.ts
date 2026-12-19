import { describe, expect, it } from "vitest";

import { openTaskWorking, roomRouteForComposer } from "./group-routing";
import type { Group } from "@/state/store";

describe("openTaskWorking", () => {
  const tasks = [
    { threadId: "goal", title: "Weekly report", createdAt: 1, working: true },
    { threadId: "chat", title: "Questions", createdAt: 2, working: false },
  ] as Group["tasks"];

  it("locks a task's composer on its own work, not a background task's", () => {
    expect(openTaskWorking({ threadId: "chat", working: true, tasks })).toBe(false);
    expect(openTaskWorking({ threadId: "goal", working: true, tasks })).toBe(true);
  });

  it("reads the room's flag when no task list came", () => {
    expect(openTaskWorking({ threadId: "dm", working: true })).toBe(true);
    expect(openTaskWorking({ threadId: "dm", working: false })).toBe(false);
  });
});

describe("who answers a line, as the composer reads it", () => {
  const members = [
    { id: "atlas", name: "Atlas" },
    { id: "milind", name: "Milind" },
  ];
  const pair = (text: string) => roomRouteForComposer(text, members, true).responders;

  it("is every member of a room, @mentioned or not", () => {
    expect(roomRouteForComposer("hello there", members, false)).toEqual({ responders: members, ambiguous: false });
    expect(roomRouteForComposer("@Milind take this", members, false)).toEqual({ responders: members, ambiguous: false });
  });

  it("is only who is @mentioned in a bot pair, on the shared Markdown, punctuation and Unicode boundaries", () => {
    expect(pair("hello")).toEqual([]);
    expect(pair("**@Milind**")).toEqual([members[1]]);
    expect(pair("(@Milind)")).toEqual([members[1]]);
    expect(pair("【@Milind】")).toEqual([members[1]]);
    expect(pair("user@Milind /@Milind")).toEqual([]);
    expect(pair("@Milindo")).toEqual([]);
    expect(pair("@Milind𐐀")).toEqual([]);
    expect(pair("İ @Milind")).toEqual([members[1]]);
  });

  it("applies the same boundaries to @everyone", () => {
    expect(pair("**@EVERYONE** hello")).toEqual(members);
    expect(pair("【@everyone】 hello")).toEqual(members);
    expect(pair("@everyone調査 hello")).toEqual([]);
    expect(pair("@everyone𐐀 hello")).toEqual([]);
    expect(pair("user@everyone /@everyone")).toEqual([]);
    expect(pair("İ @everyone")).toEqual(members);
  });
});

describe("who answers when two room members share a name", () => {
  const analyst = { id: "quill-analyst", name: "Quill" };
  const chief = { id: "quill-chief", name: "Quill" };
  const scout = { id: "scout", name: "Scout" };
  const members = [analyst, chief, scout];

  it("names the bot picked from the @ list, as the room will", () => {
    expect(roomRouteForComposer("@Quill check this", members, true, [chief.id])).toEqual({ responders: [chief], ambiguous: false });
  });

  it("names nobody for a typed name with no pick, since the room refuses that line", () => {
    expect(roomRouteForComposer("@Quill check this", members, false)).toEqual({ responders: [], ambiguous: true });
  });

  it("keeps a unique name and @everyone as they were", () => {
    expect(roomRouteForComposer("@Scout check this", members, true)).toEqual({ responders: [scout], ambiguous: false });
    expect(roomRouteForComposer("@everyone @Quill check this", members, false)).toEqual({ responders: members, ambiguous: false });
  });
});
