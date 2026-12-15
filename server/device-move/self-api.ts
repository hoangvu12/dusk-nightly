import { OWN_ONLY_HEADER } from "../device-bots/serve.ts";
import type { SessionRegistry } from "../sessions.ts";

export const MOVE_SESSION_LABEL = "Moving a bot between devices";

export type SelfSessions = Pick<SessionRegistry, "issue" | "revoke" | "list">;

export interface SelfApi {
  fetch(method: string, route: string, body?: { data: string | Buffer; type: string }): Promise<Response>;
  close(): void;
}

export function openSelfApi(url: string, sessions: SelfSessions): SelfApi {
  const issued = sessions.issue({ label: MOVE_SESSION_LABEL, scopes: ["admin", "client"] });
  return {
    fetch: (method, route, body) => fetch(`${url}${route}`, {
      method,
      headers: { authorization: `Bearer ${issued.token}`, [OWN_ONLY_HEADER]: "1", ...(body ? { "content-type": body.type } : {}) },
      ...(body ? { body: body.data } : {}),
    }),
    close: () => { sessions.revoke(issued.session.id); },
  };
}

export function revokeLeftOverSessions(sessions: SelfSessions): void {
  for (const session of sessions.list()) if (session.label === MOVE_SESSION_LABEL) sessions.revoke(session.id);
}
