import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkingMascot } from "./WorkingMascot";

const draw = (props: Partial<Parameters<typeof WorkingMascot>[0]> = {}) =>
  renderToStaticMarkup(createElement(WorkingMascot, { bot: { id: "nova", color: "green", look: "beanie" }, size: 26, ...props }));

describe("the working mascot", () => {
  it("is the bot's own tako in its look", () => {
    expect(draw()).toContain('data-look="beanie"');
  });

  it("acts out what the bot is doing", () => {
    expect(draw({ mood: "error" })).toContain('data-state="sad"');
    expect(draw({ mood: "done" })).toContain('data-state="happy"');
    expect(draw({ mood: "replying" })).toContain('data-state="streaming"');
    expect(draw()).toContain('data-state="working"');
  });
});
