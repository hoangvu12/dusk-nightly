import { useEffect, useRef, useState } from "react";

import { api, useStore, type Action, type Bot, type Group } from "@/state/store";
import { withTaskSettings } from "@/state/thread-stamps";

export type OwnerRecord = "here" | "reading" | "unreachable";
type Listed<T> = Pick<T & Bot, "id" | "threadId" | "fromIndex" | "deviceOffline"> & { tasks?: Array<{ threadId: string }> };
type Kind = "bot" | "group";

const reading = new Map<string, Promise<unknown>>();
function readOnce<T>(path: string): Promise<T> {
  let read = reading.get(path);
  if (!read) {
    read = api<T>(path).finally(() => reading.delete(path));
    reading.set(path, read);
  }
  return read as Promise<T>;
}

function settingsFrom<T extends { threadId: string; tasks?: Array<{ threadId: string }> }>(record: T & { messages?: unknown }, shown: Listed<T>) {
  const { messages: _messages, ...settings } = record;
  return { ...settings, threadId: shown.threadId, tasks: withTaskSettings(record.tasks, shown.tasks ?? []), fromIndex: undefined };
}

function applied(kind: Kind, answer: { bot?: Bot; group?: Group }, shown: Listed<Bot> | Listed<Group>): Action {
  if (kind === "bot") {
    const { defaultBot: _default, sidebarHidden: _hidden, chiefOfStaff: _chief, ...record } = answer.bot!;
    return { type: "botPatched", bot: settingsFrom(record as Bot, shown as Listed<Bot>) as Bot };
  }
  return { type: "groupPatched", group: settingsFrom(answer.group!, shown as Listed<Group>) as Group };
}

export function useOwnerRecord(kind: Kind, listed: Listed<Bot> | Listed<Group> | undefined): OwnerRecord {
  const { dispatch } = useStore();
  const [unreachable, setUnreachable] = useState(false);
  const shown = useRef(listed);
  shown.current = listed;

  useEffect(() => {
    if (!listed?.fromIndex) return;
    let current = true;
    setUnreachable(false);
    readOnce<{ bot?: Bot; group?: Group }>(`/api/${kind === "bot" ? "bots" : "groups"}/${encodeURIComponent(listed.id)}`).then((answer) => {
      if (current) dispatch(applied(kind, answer, shown.current ?? listed));
    }, () => { if (current) setUnreachable(true); });
    return () => { current = false; };
  }, [kind, listed?.id, listed?.fromIndex, listed?.deviceOffline, dispatch]);

  return !listed?.fromIndex ? "here" : unreachable ? "unreachable" : "reading";
}
