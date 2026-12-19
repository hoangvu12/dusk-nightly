import { describe, expect, it } from "vitest";

import { libraryGroups, refiled, type LibraryFactView } from "./memory-library";

let next = 0;
const fact = (over: Partial<LibraryFactView>): LibraryFactView => ({
  id: `f${++next}`, path: "/bot/behavior", type: "behavior", kind: null, name: null, text: "x", learnedAt: next, writerName: null, state: "live", ...over,
});

describe("libraryGroups", () => {
  it("lists rules, the shared profile, people, places, organizations, workstreams, then the old notes", () => {
    const groups = libraryGroups({
      facts: [
        fact({ type: "journal", path: "/bot/journal", text: "Old day" }),
        fact({ type: "workstream", name: "Tax return", text: "Tax return is due in April" }),
        fact({ type: "world", kind: "organization", name: "Iberia", text: "Iberia owes a refund" }),
        fact({ type: "world", kind: "person", name: "Sally Kim", text: "Sally Kim is a dentist" }),
        fact({ type: "world", kind: "place", name: "Lisbon", text: "Lisbon office opens at 9" }),
        fact({ type: "world", kind: "person", name: "Asha", text: "Asha is the person's sister" }),
        fact({ type: "profile", path: "/bot/profile", text: "Old note" }),
        fact({ type: "behavior", text: "Reply in short lines" }),
      ],
      shared: [fact({ type: "user_profile", path: "/user/profile", text: "Lives in Porto", writerName: "Nova" })],
    });
    expect(groups.map((group) => group.id)).toEqual(["rules", "about", "people", "places", "organizations", "workstreams", "earlier", "journal"]);
    expect(groups.find((group) => group.id === "people")!.facts.map((one) => one.name)).toEqual(["Asha", "Sally Kim"]);
  });

  it("marks what is shown every turn and what is read-only", () => {
    const groups = libraryGroups({
      facts: [fact({ type: "behavior" }), fact({ type: "world", kind: "person", name: "Asha" }), fact({ type: "profile" })],
      shared: [fact({ type: "user_profile" })],
    });
    expect(Object.fromEntries(groups.map((group) => [group.id, [group.everyTurn, group.readOnly]]))).toEqual({
      rules: [true, false], about: [true, false], people: [false, false], earlier: [false, true],
    });
  });

  it("leaves out empty groups and lines that are history or waiting for review", () => {
    expect(libraryGroups({ facts: [fact({ state: "history" }), fact({ state: "quarantine" })], shared: [] })).toEqual([]);
  });
});

describe("refiled", () => {
  it("saves a forgotten fact again into the same file", () => {
    expect(refiled(fact({ type: "world", kind: "person", name: "Asha", text: "Asha moved to Lisbon" })))
      .toEqual({ type: "world", fact: "Asha moved to Lisbon", meta: { kind: "person", name: "Asha" } });
    expect(refiled(fact({ type: "workstream", name: "Tax return", text: "Tax return is filed" })))
      .toEqual({ type: "workstream", fact: "Tax return is filed", meta: { name: "Tax return" } });
    expect(refiled(fact({ type: "behavior", text: "Reply in short lines" }))).toEqual({ type: "behavior", fact: "Reply in short lines" });
  });
});
