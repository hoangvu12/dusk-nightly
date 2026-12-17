import { z } from "zod";

import { NOT_ASKED_FOR_OUTPUT } from "../runtime/output.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

export function createSubmitOutputRoutes(deps: {
  readBody(): ReturnType<RouteContext["readBody"]>;
  assignmentId: string | undefined;
  submit(assignmentId: string, json: string): string | undefined;
}): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (method !== "POST" || path !== "/api/internal/submit-output") return PASS;
    const parsed = z.object({ json: z.string().max(200_000) }).safeParse(await deps.readBody());
    if (!parsed.success) return json(res, 400, { error: "Provide json: JSON text of at most 200000 characters." });
    const problem = deps.assignmentId ? deps.submit(deps.assignmentId, parsed.data.json) : NOT_ASKED_FOR_OUTPUT;
    return problem ? json(res, 400, { error: problem }) : json(res, 200, { ok: true });
  };
}
