import type { ModelSelection } from "./contracts.ts";
import { readyToRun, selectDefaultModelSelection, signedOut, type DefaultSelectionContext, type SelectableInstance } from "./default-model-selection.ts";
import { PASS, type RouteHandler } from "./routes/table.ts";

export type DeviceEngine = SelectableInstance & { displayName: string };

export interface EngineRow {
  id: string;
  name: string;
  installed: boolean;
  enabled: boolean;
  signedIn: boolean | null;
  connected: boolean;
  reason?: string;
}

export function engineRows(engines: readonly DeviceEngine[], context: DefaultSelectionContext): EngineRow[] {
  return engines.map((engine) => ({
    id: engine.instanceId,
    name: engine.displayName,
    installed: engine.snapshot.state === "available",
    enabled: engine.enabled !== false,
    signedIn: signedOut(engine) ? false : engine.snapshot.authenticated === true ? true : null,
    connected: readyToRun(engine, context),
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
  return `${engine.displayName} does not look signed in on ${device}, so its first turn may fail. If it does, start it again on an engine the device.engines Action shows connected.`;
}

export function deviceEngineRoutes(deps: { engines(): Promise<DeviceEngine[]>; context: DefaultSelectionContext }): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (path !== "/api/engines" || method !== "GET") return PASS;
    return json(res, 200, { engines: engineRows(await deps.engines(), deps.context) });
  };
}
