import { LOGIN_CREDENTIAL } from "../../shared/credential-request.ts";
import { EMAIL_CREDENTIAL } from "../../shared/email.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export async function useSecret(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const r = await context.client.apiResponse("/api/internal/use-secret", { method: "POST", body: JSON.stringify({ name: args.name, field: args.field }) });
  if (!r.ok) return { text: String(r.body.error ?? `use_secret failed (HTTP ${r.status}).`), isError: true };
  return { text: String(r.body.text ?? "") };
}

/** One card for a mailbox's address and password: the bot never sees either go by, and the email tools arrive when it is done. */
export async function requestEmailCard(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const r = await context.client.apiResponse("/api/internal/request-credential", {
    method: "POST",
    body: JSON.stringify({ fromBotId: context.botId, fromThreadId: context.threadId, credentialId: EMAIL_CREDENTIAL, address: args.address, reason: args.reason }),
  });
  if (!r.ok) return { text: String(r.body.error ?? `request_credential failed (HTTP ${r.status}).`), isError: true };
  if (r.body.alreadyConfigured === true) return { text: `${String(r.body.label)} is already connected. Use the email tools.` };
  return { text: "A secure card for the mailbox is ready in dusk bot, on the computer and on a freshly QR-paired phone. End this turn now and say in one line that you are waiting for it; dusk bot resumes you when the person connects it or declines." };
}

/** A website login on a sealed card: kept for fill_login, which types it; the bot never gets it back. */
export async function requestLoginCard(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const r = await context.client.apiResponse("/api/internal/request-credential", {
    method: "POST",
    body: JSON.stringify({ fromBotId: context.botId, fromThreadId: context.threadId, credentialId: LOGIN_CREDENTIAL, site: args.site, reason: args.reason }),
  });
  if (!r.ok) return { text: String(r.body.error ?? `request_credential failed (HTTP ${r.status}).`), isError: true };
  if (typeof r.body.text === "string") return { text: r.body.text };
  const site = typeof r.body.site === "string" ? r.body.site : "the site";
  return { text: `A secure login card for ${site} is now in this conversation, and the person was notified. End this turn now and say in one line that you are waiting for it; dusk bot resumes you when they save it or decline, and then you sign in with fill_login. Never ask for the password in chat.` };
}

/** A secret dusk bot does not keep: the person agrees to one use, and the bot gets a secretRef or a file path back. */
export async function requestCustomSecret(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const r = await context.client.apiResponse("/api/internal/request-credential", {
    method: "POST",
    body: JSON.stringify({ fromBotId: context.botId, fromThreadId: context.threadId, label: args.label, reason: args.reason, placeholder: args.placeholder, delivery: args.delivery, failed: args.failed, pastedAs: args.pasted_as }),
  });
  const label = typeof r.body.label === "string" ? r.body.label : "the secret";
  if (!r.ok) return { text: String(r.body.error ?? `request_credential failed (HTTP ${r.status}).`), isError: true };
  if (typeof r.body.text === "string") return { text: r.body.missing === true ? r.body.text : `${r.body.text} Continue the task.` };
  const asked = r.body.savedAs === "ref"
    ? ` ${label} was saved earlier for dusk bot's tools only, not as a file for your commands (not a file request), so this card asks for it again.`
    : r.body.savedAs === "file" ? ` ${label} was saved earlier as a file for your commands, not as a secretRef, so this card asks for it again.` : "";
  const vault = r.body.vault === "removed" ? ` The service said the saved ${label} is wrong, so dusk bot removed it from the Vault; the card tells the person and asks for a new one, so do not repeat that.`
    : r.body.vault === "flagged" ? ` The saved ${label} may be wrong, so dusk bot marked it for the person to check; the card asks them for a new one, so do not repeat that.` : "";
  return {
    text: `A secure card for ${label} is now in this conversation, in the app and on a QR-paired phone, and the person was notified. If they can't find it, tell them it is in this conversation, and the notification opens it.${asked}${vault} End this turn now with one short line in Sentence case, such as "Add your ${label} in the card above.", and nothing more; dusk bot resumes you when the person saves or declines, and tells you how to use it. Never ask for it in chat.`,
  };
}
