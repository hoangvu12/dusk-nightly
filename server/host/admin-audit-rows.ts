import type { IncomingMessage } from "node:http";

import type { WebhookTrigger } from "../../shared/webhooks.ts";
import { BOT_AUDIT_FIELDS, botAuditSnapshot, botChangeRows, TEAM_BOT_AUDIT_FIELDS, type AdminActionRow } from "../admin-activity.ts";
import { requestedBotFields, type AuditPlan } from "../admin-audit-plan.ts";
import { parsedBodyOf } from "../harness/http.ts";
import type { PublicSession, SessionRegistry } from "../sessions.ts";
import type { Store } from "../store.ts";

const WEBHOOK_AUDIT_FIELDS = ["name", "prompt", "botId", "runOn", "enabled", "eventTypes"] as const;
const hookFields = (hook: WebhookTrigger, fields: readonly string[] = WEBHOOK_AUDIT_FIELDS) =>
  Object.fromEntries(fields.map((field) => [field, (hook as unknown as Record<string, unknown>)[field] ?? null]));

export function createAdminAudit(deps: { store: Pick<Store, "bot" | "group">; sessions: Pick<SessionRegistry, "list" | "openPairings">; webhooks: () => WebhookTrigger[]; team: boolean }) {
  const BOT_AUDITED = deps.team ? TEAM_BOT_AUDIT_FIELDS : BOT_AUDIT_FIELDS;
  const auditBot = (id: string | undefined) => (id ? botAuditSnapshot(deps.store.bot(id) as unknown as Record<string, unknown> | null, BOT_AUDITED) : null);
  const auditHook = (id: string | undefined) => (id ? deps.webhooks().find((one) => one.id === id) : undefined);

  function auditRows(
    plan: AuditPlan,
    req: IncomingMessage,
    path: string,
    before: { bot: Record<string, unknown> | null; botName?: string; hook?: WebhookTrigger; session?: PublicSession; roomFloor?: unknown },
    answered: unknown,
  ): Array<Omit<AdminActionRow, "at" | "actor">> {
    const rows: Array<Omit<AdminActionRow, "at" | "actor">> = [];
    const reply = answered && typeof answered === "object" ? answered as Record<string, unknown> : {};
    const idOf = (value: unknown) => (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string" ? (value as { id: string }).id : undefined);
    if (plan.botId) {
      rows.push(...botChangeRows({ id: plan.botId, name: deps.store.bot(plan.botId)?.name }, before.bot, auditBot(plan.botId), requestedBotFields(req, path), BOT_AUDITED));
    }
    if (plan.createsBots) {
      const created = [idOf(reply.bot), ...(Array.isArray(reply.bots) ? reply.bots.map(idOf) : [])].filter((id): id is string => Boolean(id));
      for (const id of new Set(created)) {
        const fields = auditBot(id);
        if (fields) rows.push({ category: "bot", action: "bot.create", target: { kind: "bot", id, name: deps.store.bot(id)!.name }, after: fields });
      }
    }
    if (plan.deletesBot && before.bot && !deps.store.bot(plan.deletesBot)) {
      rows.push({ category: "bot", action: "bot.delete", target: { kind: "bot", id: plan.deletesBot, ...(before.botName ? { name: before.botName } : {}) }, before: before.bot });
    }
    const hookTarget = (hook: WebhookTrigger) => ({ kind: "webhook", id: hook.id, name: hook.name });
    if (plan.createsWebhook) {
      const hook = auditHook(idOf(reply.webhook));
      if (hook) rows.push({ category: "webhook", action: "webhook.create", target: hookTarget(hook), after: hookFields(hook) });
    }
    if (plan.webhookId && before.hook) {
      const after = auditHook(plan.webhookId);
      if (!after) rows.push({ category: "webhook", action: "webhook.delete", target: hookTarget(before.hook), before: hookFields(before.hook) });
      else if (path.endsWith("/rotate")) rows.push({ category: "webhook", action: "webhook.rotate-secret", target: hookTarget(after) });
      else {
        const body = parsedBodyOf(req);
        const named = body && typeof body === "object" ? Object.keys(body) : [];
        const changed = WEBHOOK_AUDIT_FIELDS.filter((field) => named.includes(field) &&
          JSON.stringify(hookFields(before.hook!, [field])) !== JSON.stringify(hookFields(after, [field])));
        if (changed.length) {
          rows.push({ category: "webhook", action: "webhook.update", target: hookTarget(after), changed: [...changed], before: hookFields(before.hook, changed), after: hookFields(after, changed) });
        }
      }
    }
    if (before.session && !deps.sessions.list().some((session) => session.id === before.session!.id)) {
      const session = before.session;
      rows.push({ category: "session", action: "session.revoke", target: { kind: "session", id: session.id, name: session.email ?? session.label },
        before: { label: session.label, ...(session.email ? { email: session.email } : {}), scopes: session.scopes } });
    }
    if (plan.pairing) {
      const pairing = deps.sessions.openPairings().find((candidate) => candidate.id === reply.id);
      if (pairing) rows.push({ category: "session", action: "pairing.create", target: { kind: "pairing", name: pairing.label }, after: { label: pairing.label, scopes: pairing.scopes } });
    }
    if (plan.engineAction) rows.push({ category: "engine", action: `engine.${plan.engineAction.action}`, target: { kind: "engine", id: plan.engineAction.id } });
    const roomBody = plan.roomId ? parsedBodyOf(req) : undefined;
    const room = plan.roomId ? deps.store.group(plan.roomId) : undefined;
    if (room && roomBody && typeof roomBody === "object" && (roomBody as { resetAudience?: unknown }).resetAudience === true) {
      rows.push({ category: "visibility", action: "room.audience-reset", target: { kind: "room", id: room.id, name: room.name },
        changed: ["audienceFloor"], before: { audienceFloor: before.roomFloor ?? "everyone" }, after: { audienceFloor: room.audienceFloor ?? "everyone" } });
    }
    return rows;
  }

  return { bot: auditBot, hook: auditHook, rows: auditRows };
}
