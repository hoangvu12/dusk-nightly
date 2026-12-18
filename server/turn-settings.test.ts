import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AppConfig } from "./config.ts";
import { claudeUserSkillsDir, settingsTurnFields } from "./turn-settings.ts";

const OFF = { claudeUserMcp: false, claudeUserSkills: false, claudeUserSetup: false };
const SKILLS = { ...OFF, claudeUserSkills: true };
const MCP = { ...OFF, claudeUserMcp: true };

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "dusk-turn-settings-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the person's own Claude Code skills", () => {
  it("links the whole folder, so a skill's scripts and later edits come along", () => {
    const home = temp(), data = temp();
    mkdirSync(join(home, ".claude", "skills", "deploy", "scripts"), { recursive: true });
    writeFileSync(join(home, ".claude", "skills", "deploy", "SKILL.md"), "v1");
    const root = claudeUserSkillsDir(data, home)!;
    expect(root).toBe(join(data, "claude-user-skills"));

    writeFileSync(join(home, ".claude", "skills", "deploy", "SKILL.md"), "v2");
    writeFileSync(join(home, ".claude", "skills", "deploy", "scripts", "run.sh"), "echo");
    expect(readFileSync(join(root, ".claude", "skills", "deploy", "SKILL.md"), "utf8")).toBe("v2");
    expect(existsSync(join(root, ".claude", "skills", "deploy", "scripts", "run.sh"))).toBe(true);
    expect(claudeUserSkillsDir(data, home)).toBe(root);
  });

  it("has nothing to add without a skills folder", () => {
    expect(claudeUserSkillsDir(temp(), temp())).toBeNull();
  });

  it("follows the skills folder when it is somewhere else now", () => {
    const data = temp(), first = temp(), second = temp();
    for (const home of [first, second]) mkdirSync(join(home, ".claude", "skills"), { recursive: true });
    claudeUserSkillsDir(data, first);
    const root = claudeUserSkillsDir(data, second)!;
    expect(resolve(readlinkSync(join(root, ".claude", "skills")))).toBe(resolve(join(second, ".claude", "skills")));
  });
});

describe("turn fields from Settings", () => {
  it("adds the skills folder only when its switch is on", () => {
    const data = temp(), home = temp();
    mkdirSync(join(home, ".claude", "skills"), { recursive: true });
    expect(settingsTurnFields({} as AppConfig, OFF, data, false, undefined, home)).not.toHaveProperty("userSkillsDir");
    expect(settingsTurnFields({} as AppConfig, SKILLS, data, false, undefined, home).userSkillsDir).toBe(join(data, "claude-user-skills"));
  });

  it("takes the link away once the switch is off, never what it points to", () => {
    const data = temp(), home = temp();
    mkdirSync(join(home, ".claude", "skills", "deploy"), { recursive: true });
    writeFileSync(join(home, ".claude", "skills", "deploy", "SKILL.md"), "mine");
    settingsTurnFields({} as AppConfig, SKILLS, data, false, undefined, home);
    expect(existsSync(join(data, "claude-user-skills", ".claude", "skills"))).toBe(true);
    settingsTurnFields({} as AppConfig, OFF, data, false, undefined, home);
    expect(existsSync(join(data, "claude-user-skills"))).toBe(false);
    expect(readFileSync(join(home, ".claude", "skills", "deploy", "SKILL.md"), "utf8")).toBe("mine");
  });

  it("points the turn at this Device's own ~/.claude only when the setup switch is on", () => {
    const home = temp();
    expect(settingsTurnFields({} as AppConfig, OFF, temp(), false, undefined, home)).not.toHaveProperty("claudeUserSetupDir");
    const on = settingsTurnFields({} as AppConfig, { ...OFF, claudeUserSetup: true }, temp(), false, undefined, home);
    expect(on.claudeUserSetupDir).toBe(join(home, ".claude"));
    expect(on).not.toHaveProperty("claudeCodeMcp");
  });

  it("gives a turn only the Claude Code servers switched on for its bot, with the MCP switch on and no organization's MCP limit", () => {
    const cfg = {} as AppConfig, home = temp();
    const github = { command: "npx", args: ["-y", "github-mcp"] }, sentry = { type: "http", url: "https://mcp.sentry.example/mcp" };
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { "/work": { mcpServers: { local: { command: "x" } } } }, mcpServers: { github, sentry } }));
    expect(settingsTurnFields(cfg, MCP, temp(), false, ["notes", "claude-code:sentry"], home).claudeCodeMcp).toEqual({ sentry });
    expect(settingsTurnFields(cfg, MCP, temp(), false, undefined, home).claudeCodeMcp).toEqual({ github, sentry });
    expect(settingsTurnFields(cfg, MCP, temp(), false, ["notes"], home)).not.toHaveProperty("claudeCodeMcp");
    expect(settingsTurnFields(cfg, OFF, temp(), false, undefined, home)).not.toHaveProperty("claudeCodeMcp");
    expect(settingsTurnFields(cfg, MCP, temp(), true, undefined, home)).not.toHaveProperty("claudeCodeMcp");
    expect(settingsTurnFields(cfg, MCP, temp(), false, undefined, home)).not.toHaveProperty("userSkillsDir");
  });
});
