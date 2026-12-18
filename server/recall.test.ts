import { describe, expect, it } from "vitest";

import { recallMatchTerm, recallTerms } from "./message-db.ts";

describe("search terms", () => {
  it("keeps signs, symbols and versions, drops filler and punctuation", () => {
    expect(recallTerms("What is my balance, -10 or 10? Do you remember C++ v2.1!")).toEqual(["balance", "-10", "10", "c++", "v2.1"]);
  });

  it("drops greetings, so a hello never finds a bot's own greeting", () => {
    expect(recallTerms("Hi! Quick intro: I'm Omkar")).toEqual(["intro", "omkar"]);
  });

  it("matches singular and plural, but never turns a symbol into a prefix", () => {
    expect(recallMatchTerm("restaurants")).toBe('"restaurant"*');
    expect(recallMatchTerm("restaurant")).toBe('"restaurant"*');
    expect(recallMatchTerm("class")).toBe('"class"*');
    expect(recallMatchTerm("c++")).toBeNull();
    expect(recallMatchTerm("-10")).toBeNull();
    expect(recallMatchTerm("tea")).toBe('"tea"');
  });

  it("splits words at ordinary punctuation without splitting semantic symbols", () => {
    for (const query of ["invoice/payment", "invoice-payment", "invoice,payment", "invoice:payment", "invoice—payment"]) {
      expect(recallTerms(query)).toEqual(["invoice", "payment"]);
    }
    expect(recallTerms("-10 C++ v2.1")).toEqual(["-10", "c++", "v2.1"]);
  });
});
