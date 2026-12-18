import { z } from "zod";

import { CONFIG_SECRET_MAPS, CONFIG_SECRET_PATHS, configSecrets } from "../../shared/saved-secrets.ts";
import { BORDERLINE } from "./borderline.ts";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type Risk = "everyday" | "approval";

export interface Action {
  id: string;
  title: string;
  method: Method;
  path: string;
  input: z.ZodObject;
  queryFields: readonly string[];
  body: "json" | "base64-field";
  risk: Risk;
  asksFirst(input: Record<string, unknown>): boolean;
  personOnly: { doneIn: string } | null;
  otherDevice: boolean;
  done: string | null;
}

interface Options {
  risk: Risk | "borderline";
  personOnly?: string;
  otherDevice?: true;
  query?: readonly string[];
  body?: "base64-field";
  asksOnlyWhen?: (input: Record<string, unknown>) => boolean;
  done?: string;
}

const KEY_TYPED_BY_PERSON = "A key is typed by the person, in Settings, never sent by a bot.";

export function action(id: string, route: `${Method} /api/${string}`, title: string, fields: Record<string, z.ZodType>, options: Options): Action {
  const [method, path] = route.split(" ") as [Method, string];
  const risk = riskOf(id, options.risk);
  if (options.asksOnlyWhen && risk !== "approval") throw new Error(`${id} asks only for approval Actions`);
  const params = Object.fromEntries([...path.matchAll(/:(\w+)/g)].map(([, name]) => [name!, z.string().min(1)]));
  const strict = z.strictObject({ ...params, ...fields });
  const input = path === "/api/config" && !options.personOnly
    ? strict.refine((body) => configSecrets(body).size === 0, KEY_TYPED_BY_PERSON)
    : strict;
  return {
    id,
    title,
    method,
    path,
    input,
    queryFields: method === "GET" ? Object.keys(fields) : options.query ?? [],
    body: options.body ?? "json",
    risk,
    asksFirst: (input) => risk === "approval" && (options.asksOnlyWhen?.(input) ?? true),
    personOnly: options.personOnly ? { doneIn: options.personOnly } : null,
    otherDevice: options.otherDevice ?? false,
    done: options.done ?? null,
  };
}

function riskOf(id: string, risk: Risk | "borderline"): Risk {
  const decided = Object.hasOwn(BORDERLINE, id) ? BORDERLINE[id as keyof typeof BORDERLINE] : undefined;
  if (risk !== "borderline") {
    if (decided) throw new Error(`${id} has a fixed risk, so take it out of BORDERLINE`);
    return risk;
  }
  if (!decided) throw new Error(`${id} is borderline: decide its risk in BORDERLINE`);
  return decided.risk;
}

function keyFields(value: z.ZodType): Record<string, z.ZodType> {
  const groups = new Map<string, Record<string, z.ZodType>>();
  const add = (path: string, field: z.ZodType) => {
    const [group, name] = path.split(".") as [string, string];
    groups.set(group, { ...groups.get(group), [name]: field.optional() });
  };
  for (const path of CONFIG_SECRET_PATHS) add(path, value);
  for (const path of CONFIG_SECRET_MAPS) add(path, z.record(z.string(), value));
  return Object.fromEntries([...groups].map(([group, shape]) => [group, z.strictObject(shape).optional()]));
}

export const SECRET_KEYS = keyFields(z.string().min(1));
export const REMOVED_KEYS = keyFields(z.literal(""));
