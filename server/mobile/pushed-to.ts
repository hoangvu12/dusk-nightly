import { createHash } from "node:crypto";

import type { NotificationLogEntry } from "../../shared/notification.ts";

export type PushRegistrationDigest = string;

export interface NotifyPhonesOptions { adminOnly?: boolean; person?: string; relayedPushedTo?: readonly PushRegistrationDigest[] }

export const pushDigest = (registration: { service: string; token: string }): PushRegistrationDigest =>
  createHash("sha256").update(`${registration.service}:${registration.token}`).digest("hex");

let pushedTo: ((adminOnly: boolean) => PushRegistrationDigest[]) | null = null;

export function reportPushedTo(list: (adminOnly: boolean) => PushRegistrationDigest[]): void {
  pushedTo = list;
}

export function pushedFrame(notification: Pick<NotificationLogEntry, "forPerson">, options: { adminOnly?: boolean } = {}): { pushedTo?: PushRegistrationDigest[] } {
  const digests = notification.forPerson ? [] : pushedTo?.(options.adminOnly === true) ?? [];
  return digests.length ? { pushedTo: digests } : {};
}
