import assert from "node:assert/strict";
import test from "node:test";

import { createDesktopCommands, DESKTOP_COMMAND, DESKTOP_COMMAND_RESULT, DESKTOP_COMMANDS_OFFER, DESKTOP_COMMANDS_WANTED } from "./desktop-commands.mjs";

function server() {
  const heard = [];
  let answered = () => {};
  return {
    heard,
    answer: new Promise((resolve) => { answered = resolve; }),
    postMessage(message) { heard.push(message); if (message.type === DESKTOP_COMMAND_RESULT) answered(message); },
  };
}

test("tells its own server the settings it holds when asked, and answers that server's command", async () => {
  const own = server();
  let current = own;
  const changed = [];
  const commands = createDesktopCommands({ isCurrent: (proc) => proc === current });
  commands.add("open-at-login", ({ on }) => { changed.push(on); return { on }; });

  assert.equal(commands.receive(own, { type: DESKTOP_COMMANDS_WANTED }), true);
  assert.deepEqual(own.heard, [{ type: DESKTOP_COMMANDS_OFFER, commands: ["open-at-login"] }]);

  assert.equal(commands.receive(own, { type: DESKTOP_COMMAND, requestId: "r1", command: "open-at-login", input: { on: false } }), true);
  assert.deepEqual(await own.answer, { type: DESKTOP_COMMAND_RESULT, requestId: "r1", ok: true, state: { on: false } });
  assert.deepEqual(changed, [false]);

  const replaced = server();
  current = replaced;
  commands.receive(own, { type: DESKTOP_COMMAND, requestId: "r2", command: "open-at-login", input: { on: true } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(changed, [false], "a server this app no longer runs changes nothing");
  commands.receive(own, { type: DESKTOP_COMMANDS_WANTED });
  assert.equal(own.heard.length, 2, "and gets no answer, not even the list");
});

test("answers a command it doesn't hold, or one that fails, with the reason", async () => {
  const own = server();
  const commands = createDesktopCommands({ isCurrent: () => true });
  commands.add("keep-awake", () => { throw new Error("The settings file is read-only."); });

  commands.receive(own, { type: DESKTOP_COMMAND, requestId: "r1", command: "cloud-mac", input: {} });
  assert.deepEqual(await own.answer, { type: DESKTOP_COMMAND_RESULT, requestId: "r1", ok: false, error: "This app has no setting called cloud-mac." });

  const again = server();
  commands.receive(again, { type: DESKTOP_COMMAND, requestId: "r2", command: "keep-awake", input: {} });
  assert.deepEqual(await again.answer, { type: DESKTOP_COMMAND_RESULT, requestId: "r2", ok: false, error: "The settings file is read-only." });
});
