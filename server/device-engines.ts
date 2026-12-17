import type { ModelSelection } from "./contracts.ts";
import { defaultModel, readyToRun, selectDefaultModelSelection, signedOut, type DefaultSelectionContext, type SelectableInstance } from "./default-model-selection.ts";
import { appRequest } from "./device-bots/serve.ts";
import { onlineDevice, onlineNow, whyNotOnline, type DeviceLink } from "./device-link/link.ts";
import { DeviceLinkError } from "./device-link/route.ts";
import { PASS, type RouteHandler } from "./routes/table.ts";

export type DeviceEngine = SelectableInstance & { displayName: string };

export interface EngineRow {
  id: string;
  name: string;
  installed: boolean;
  enabled: boolean;
  signedIn: boolean | null;
  connected: boolean;
  defaultModel: string;
  reason?: string;
}

interface ModelRow {
  id: string;
  label: string;
}

type Answer = { status: number; body: { error?: string; engines?: EngineRow[]; engine?: { id: string; name: string }; models?: ModelRow[] } };

const MODELS_PATH = /^\/api\/engines\/([^/]+)\/models$/;

export function engineRows(engines: readonly DeviceEngine[], context: DefaultSelectionContext): EngineRow[] {
  return engines.map((engine) => ({
    id: engine.instanceId,
    name: engine.displayName,
    installed: engine.snapshot.state === "available",
    enabled: engine.enabled !== false,
    signedIn: signedOut(engine) ? false : engine.snapshot.authenticated === true ? true : null,
    connected: readyToRun(engine, context),
    defaultModel: defaultModel(engine),
    ...(engine.snapshot.reason ? { reason: engine.snapshot.reason } : {}),
  }));
}

export function threadEngine(engines: readonly DeviceEngine[], usual: ModelSelection, named: boolean, context: DefaultSelectionContext): ModelSelection {
  const own = engines.find((engine) => engine.instanceId === usual.instanceId);
  if (named || (own && readyToRun(own, context))) return usual;
  const ready = selectDefaultModelSelection(engines.filter((engine) => readyToRun(engine, context)), undefined, context);
  return ready.instanceId ? ready : usual;
}

export function signInWarning(engines: readonly DeviceEngine[], selection: ModelSelection, device: string): string | undefined {
  const engine = engines.find((one) => one.instanceId === selection.instanceId);
  if (!engine || !signedOut(engine)) return undefined;
  return `${engine.displayName} does not look signed in on ${device}, so its first turn may fail. If it does, start it again on an engine list_engines shows can run now.`;
}

function engineModels(engine: DeviceEngine): ModelRow[] {
  const first = defaultModel(engine);
  const options = engine.models.options.filter((option) => option.id.trim());
  const label = (id: string) => options.find((option) => option.id === id)?.label ?? id;
  return [...(first ? [{ id: first, label: label(first) }] : []), ...options.filter((option) => option.id !== first).map(({ id }) => ({ id, label: label(id) }))];
}

async function answerFor(path: string, deps: { engines(): Promise<DeviceEngine[]>; context: DefaultSelectionContext }): Promise<Answer | null> {
  if (path === "/api/engines") return { status: 200, body: { engines: engineRows(await deps.engines(), deps.context) } };
  const asked = MODELS_PATH.exec(path);
  if (!asked) return null;
  const engines = await deps.engines();
  const id = decodeURIComponent(asked[1]!);
  const engine = engines.find((one) => one.instanceId === id);
  if (!engine) return { status: 404, body: { error: `No engine "${id}". Its engines: ${engines.map((one) => one.instanceId).join(", ")}.` } };
  return { status: 200, body: { engine: { id, name: engine.displayName }, models: engineModels(engine) } };
}

export function deviceEngineRoutes(deps: { engines(): Promise<DeviceEngine[]>; context: DefaultSelectionContext }): RouteHandler {
  return async ({ res, path, method, json }) => {
    const answer = method === "GET" ? await answerFor(path, deps) : null;
    if (!answer) return PASS;
    return json(res, answer.status, answer.body);
  };
}

function whyNot(row: EngineRow): string {
  if (!row.installed) return row.reason ? `not installed (${row.reason})` : "not installed";
  if (!row.enabled) return "switched off";
  if (row.signedIn === false) return "signed out";
  return row.reason ?? "not ready";
}

const engineLine = (row: EngineRow) =>
  `- ${row.id} (${row.name}): ${row.connected ? "can run now" : `can't run now, ${whyNot(row)}`}${row.defaultModel ? `; default model ${row.defaultModel}` : ""}`;

function listText(device: string, body: Answer["body"]): string {
  if (body.engines) {
    return [`Engines on ${device}. Pass an id as model_selection.instanceId; list_models gives its model ids:`, ...body.engines.map(engineLine)].join("\n");
  }
  const { engine, models = [] } = body;
  if (!models.length) return `${engine?.name} (${engine?.id}) on ${device} lists no models.`;
  return [`${engine?.name} (${engine?.id}) on ${device}, default first. Pass an id as model_selection.model exactly as written:`,
    ...models.map((model) => `- ${model.id}${model.label === model.id ? "" : ` (${model.label})`}`)].join("\n");
}

export function engineListRoutes(deps: { link: Pick<DeviceLink, "name" | "devices" | "call">; engines(): Promise<DeviceEngine[]>; context: DefaultSelectionContext }): RouteHandler {
  const { link } = deps;
  return async ({ res, url, path, method, json }) => {
    if (path !== "/api/internal/engines" || method !== "GET") return PASS;
    const engine = url.searchParams.get("engine");
    const asked = engine === null ? "/api/engines" : `/api/engines/${encodeURIComponent(engine)}/models`;
    const wanted = url.searchParams.get("device")?.trim();
    const device = wanted ? onlineDevice(link, wanted) : undefined;
    if (device instanceof DeviceLinkError) return json(res, device.status, { error: device.message });
    let answer: Answer;
    if (!device || device.self) answer = (await answerFor(asked, deps))!;
    else {
      try {
        const read = await link.call(device.id, appRequest, { method: "GET", path: asked });
        answer = { status: read.status, body: JSON.parse(Buffer.from(read.body, "base64").toString("utf8")) as Answer["body"] };
      } catch (error) {
        if (!(error instanceof DeviceLinkError)) throw error;
        if (error.status < 502) return json(res, 502, { error: `${device.name} refused it: ${error.message}` });
        const devices = link.devices();
        return json(res, 503, { error: `${whyNotOnline(devices.find((one) => one.id === device.id) ?? device)} ${onlineNow(devices.filter((one) => one.id !== device.id))}` });
      }
    }
    const where = device?.name ?? link.name;
    if (answer.status !== 200) return json(res, answer.status, { error: `On ${where}: ${answer.body.error ?? `it answered ${answer.status}`}` });
    return json(res, 200, { text: listText(where, answer.body) });
  };
}
