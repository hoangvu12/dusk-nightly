import { composioActionPhrase } from "@/lib/approval-summary";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import type { Message } from "@/state/store";

type StepTool = Pick<NonNullable<Message["tool"]>, "name" | "summary" | "whose" | "label" | "input">;

const STEP_KEYS: Record<string, LocaleKey> = {
  bash: "toolStep.runCommand",
  shell: "toolStep.runCommand",
  terminal: "toolStep.runCommand",
  run_command: "toolStep.runCommand",
  execute: "toolStep.runCommand",
  computer_exec: "toolStep.runCommand",
  read: "toolStep.readFile",
  read_file: "toolStep.readFile",
  view: "toolStep.readFile",
  write: "toolStep.writeFile",
  create_file: "toolStep.writeFile",
  edit: "toolStep.editFile",
  multiedit: "toolStep.editFile",
  str_replace: "toolStep.editFile",
  apply_patch: "toolStep.editFile",
  notebookedit: "toolStep.editFile",
  delete: "toolStep.deleteFile",
  grep: "toolStep.searchFiles",
  glob: "toolStep.searchFiles",
  find: "toolStep.searchFiles",
  search: "toolStep.searchFiles",
  ls: "toolStep.searchFiles",
  websearch: "toolStep.searchWeb",
  web_search: "toolStep.searchWeb",
  webfetch: "toolStep.openWebPage",
  web_fetch: "toolStep.openWebPage",
  fetch: "toolStep.openWebPage",
  open_url: "toolStep.openWebPage",
  screenshot: "toolStep.lookAtScreen",
  computer_screenshot: "toolStep.lookAtScreen",
  click: "toolStep.useComputer",
  type_text: "toolStep.useComputer",
  press_key: "toolStep.useComputer",
  scroll: "toolStep.useComputer",
  computer_batch: "toolStep.useComputer",
  todowrite: "toolStep.updatePlan",
  update_plan: "toolStep.updatePlan",
  schedule: "toolStep.waitForBackgroundTask",
  manage_task: "toolStep.checkBackgroundTask",
  command_status: "toolStep.checkBackgroundTask",
  send_command_input: "toolStep.runCommand",
  read_terminal: "toolStep.runCommand",
  view_file: "toolStep.readFile",
  list_dir: "toolStep.searchFiles",
  grep_search: "toolStep.searchFiles",
  find_by_name: "toolStep.searchFiles",
  write_to_file: "toolStep.writeFile",
  replace_file_content: "toolStep.editFile",
  multi_replace_file_content: "toolStep.editFile",
  search_web: "toolStep.searchWeb",
  read_url_content: "toolStep.openWebPage",
  browser_subagent: "toolStep.useBrowser",
  invoke_subagent: "toolStep.askHelper",
  manage_subagents: "toolStep.askHelper",
  task: "toolStep.askHelper",
  agent: "toolStep.askHelper",
  think: "toolStep.think",
  list_bots: "toolStep.checkTeam",
  list_rooms: "toolStep.checkTeam",
  list_room_targets: "toolStep.checkTeam",
  web_search_many: "toolStep.searchWeb",
  vm_exec: "toolStep.runCommand",
  x_search: "toolStep.searchX",
  coordinate_bots: "toolStep.askTeammate",
  post_to_room: "toolStep.postToRoom",
  session_search: "toolStep.searchPastChats",
  memory_update: "toolStep.updateMemory",
  recall_memory: "toolStep.recallMemory",
  tell_me_about: "toolStep.tellMeAbout",
  commitment: "toolStep.commitment",
  attach_file: "toolStep.attachFile",
  tool_result_read: "toolStep.readResult",
  select_computer: "toolStep.pickComputer",
  trigger: "toolStep.manageAutomations",
  trigger_info: "toolStep.checkAutomations",
  tool: "toolStep.useTool",
  other: "toolStep.useTool",
  mcp: "toolStep.useTool",
};

function contactAction(input: string | undefined): unknown {
  try {
    return (JSON.parse(input ?? "") as { action?: unknown })?.action;
  } catch {
    return undefined;
  }
}

/** Everything in the chat window is sentence case, a name made from a tool's own id too. */
function sentence(words: string): string {
  const flat = words.replace(/\s+/g, " ").trim();
  return flat.charAt(0).toUpperCase() + flat.slice(1);
}

/** Whose own app or MCP server a step used, after its label: "Fetch emails · using Ada's Gmail". */
export function withWhose(label: string, tool: Pick<StepTool, "whose">): string {
  return tool.whose ? `${label} · ${t("toolStep.usingWhose", { person: tool.whose.person, app: tool.whose.app })}` : label;
}

export function toolStepLabel(tool: StepTool): string {
  return withWhose(stepWords(tool), tool);
}

function stepWords(tool: StepTool): string {
  const { name } = tool;
  if (tool.label) return tool.label;
  // Codex and ACP title a command's chip with the command line; only a command carries a summary.
  if (tool.summary) return t("toolStep.runCommand");
  // Antigravity titles a call with no summary of its own "Run <tool id>"; a phrase like "Run tests" stays as it is.
  const ran = /^Run ([a-z][a-z0-9_]*)$/.exec(name)?.[1];
  const id = ran && (ran.includes("_") || STEP_KEYS[ran]) ? ran : name;
  // Claude names a call mcp__agents__tool; the chat runtime names it agents_tool.
  const bare = id.replace(/^mcp__.+?__(?=.)/, "").replace(/^agents_(?=.)/, "");
  if (bare.toLowerCase() === "vault_contact") return t(contactAction(tool.input) === "save" ? "toolStep.saveContact" : "toolStep.lookUpContact");
  const key = STEP_KEYS[bare.toLowerCase()];
  if (key) return t(key);
  if (/\s/.test(id)) return id;
  if (/(?:^|_)browser_/i.test(bare)) return t("toolStep.useBrowser");
  const composio = composioActionPhrase(bare);
  if (composio) return sentence(composio);
  const words = bare
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.:]+/g, " ")
    .toLowerCase();
  return sentence(words) || t("toolStep.useTool");
}
