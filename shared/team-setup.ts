import type { StoredBodyId } from "./bot-body.ts";
import type { TakoLookId } from "./tako-looks.ts";
import type { MausColor, ModelSelection, Surface } from "./wire.ts";

export interface TeamSetupFields {
  name?: string;
  title?: string;
  description?: string;
  soul?: string;
  /** Create only: the folder the new bot's tools work in. "" = private workspace. */
  cwd?: string;
  /** Create only: the new bot's colour, pixel body and tako look. */
  color?: MausColor;
  mascotBody?: StoredBodyId | null;
  look?: TakoLookId;
  /** Create only: the MCP servers its role needs; every other starts off for it. */
  mcpServers?: string[];
  /** Create only: where the new bot works, from the person's New bot defaults; never chosen by a bot. */
  computer?: Surface | "off";
  autoStartVps?: boolean;
  section?: string;
  modelSelection?: ModelSelection;
  chiefOfStaff?: boolean;
}

export interface TeamSetupOperation {
  action: "create" | "update";
  botId: string;
  threadId?: string;
  fields: TeamSetupFields;
  expectedRevision?: string;
}

export interface TeamSetupResult {
  state: "applied" | "denied" | "cancelled" | "failed";
  bots: Array<{ id: string; name: string; action: "created" | "updated" | "deleted"; section?: string; modelSelection?: ModelSelection; chiefOfStaff?: boolean }>;
  newTeams: string[];
  error?: string;
}

/** The complete, reviewed operation. It never accepts executable permissions. */
export interface TeamSetupRequest {
  version: 1;
  requestId: string;
  botId: string;
  threadId: string;
  reason: string;
  createdAt: number;
  requesterRevision: string;
  operations: TeamSetupOperation[];
  newTeams: string[];
  deletion?: { botId: string; name: string; expectedRevision: string };
  /** A bot that is not a Chief making one bot in its own sidebar section because its person asked it directly. */
  byPerson?: true;
  result?: TeamSetupResult;
  resumed?: boolean;
  /** Set when the setup applied on its own (direct-apply.ts) and Undo can reverse it. */
  undo?: TeamSetupUndo;
}

/** Undo deletes the bots a setup created while still unused, gives each updated bot back the values the card showed and
 * the Chief its earlier teams; `revisions` pin every bot it touched as it applied, so a later change refuses Undo. */
export interface TeamSetupUndo {
  created: string[];
  before: Array<{ botId: string; fields: TeamSetupFields }>;
  revisions: Record<string, string>;
}
