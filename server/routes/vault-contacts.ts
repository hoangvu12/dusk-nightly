import type { VaultContacts } from "../host/vault-contacts.ts";
import type { ContactInput } from "../../shared/vault-contacts.ts";
import { PASS, type RouteHandler } from "./table.ts";

const BASE = "/api/vault/contacts";
const ONE = /^\/api\/vault\/contacts\/([\w-]{1,128})$/u;

function input(body: unknown): ContactInput | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const raw = body as Record<string, unknown>;
  return { name: raw.name as string, relation: raw.relation as string, emails: raw.emails as string[], phones: raw.phones as string[], addresses: raw.addresses as string[] };
}

export function createVaultContactRoutes(contacts: VaultContacts, owner: () => string): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (path !== BASE && !path.startsWith(`${BASE}/`)) return PASS;
    res.setHeader("cache-control", "no-store");
    if (path === BASE && method === "GET") return json(res, 200, { contacts: contacts.list(owner()) });
    if (method !== "GET" && method !== "DELETE" && String(req.headers["content-type"] ?? "").split(";", 1)[0]!.trim().toLowerCase() !== "application/json") {
      return json(res, 415, { error: "content-type must be application/json" });
    }
    if (path === BASE && method === "POST") {
      const fields = input(await readBody(req, 32_768));
      if (!fields) return json(res, 400, { error: "send the contact as a JSON object" });
      const saved = contacts.save(owner(), fields);
      return saved.ok ? json(res, 201, { contact: saved.contact }) : json(res, 400, { error: saved.error });
    }
    const id = ONE.exec(path)?.[1];
    if (!id) return json(res, 404, { error: "no such contact" });
    if (method === "DELETE") return contacts.remove(owner(), id) ? json(res, 200, { ok: true }) : json(res, 404, { error: "no such contact" });
    if (method === "PUT") {
      const fields = input(await readBody(req, 32_768));
      if (!fields) return json(res, 400, { error: "send the contact as a JSON object" });
      const saved = contacts.save(owner(), { ...fields, id });
      return saved.ok ? json(res, 200, { contact: saved.contact }) : json(res, saved.error === "No such contact." ? 404 : 400, { error: saved.error });
    }
    return json(res, 405, { error: "method not allowed" });
  };
}
