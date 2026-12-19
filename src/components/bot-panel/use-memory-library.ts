import { useEffect, useState } from "react";

import { t } from "@/lib/i18n";
import {
  fetchDigests, fetchLibrary, forgetFact, importLibrary, keepFact, libraryGroups, rollBackLibrary, saveFact, searchLibrary, undoForget,
  type DigestPeriod, type DigestView, type LibraryFactView, type LibraryView, type NewFact,
} from "@/lib/memory-library";
import { friendlyError } from "@/lib/plain-error";
import type { Bot } from "@/state/store";

const SEARCH_DELAY_MS = 250;

export function useMemoryLibrary(bot: Pick<Bot, "id" | "memoryEnabled" | "busy">) {
  const [read, setRead] = useState<{ botId: string; view: LibraryView | null; failed: boolean }>({ botId: bot.id, view: null, failed: false });
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forgotten, setForgotten] = useState<{ id: number; restore: () => Promise<void> } | null>(null);
  const memoryOn = bot.memoryEnabled !== false;
  const busy = Boolean(bot.busy);

  const reload = async (cancelled?: () => boolean) => {
    try {
      const view = await fetchLibrary(bot.id);
      if (!cancelled?.()) setRead({ botId: bot.id, view, failed: false });
    } catch {
      if (!cancelled?.()) setRead((current) => ({ botId: bot.id, view: current.botId === bot.id ? current.view : null, failed: true }));
    }
  };

  useEffect(() => {
    if (!memoryOn) return;
    let cancelled = false;
    void reload(() => cancelled);
    return () => { cancelled = true; };
  }, [bot.id, memoryOn, busy]);

  const act = async (change: () => Promise<unknown>): Promise<string | null> => {
    setWorking(true);
    setError(null);
    try {
      await change();
      await reload();
      return null;
    } catch (cause) {
      const message = friendlyError(cause, t("botPanel.memory.changeFailed"));
      setError(message);
      return message;
    } finally {
      setWorking(false);
    }
  };

  const forget = (fact: LibraryFactView) => act(async () => {
    const { undo } = await forgetFact(bot.id, fact.id);
    setForgotten((last) => ({
      id: (last?.id ?? 0) + 1,
      restore: async () => {
        await undoForget(bot.id, undo);
        await reload();
      },
    }));
  });

  const own = read.botId === bot.id;
  return {
    memoryOn,
    view: own ? read.view : null,
    readFailed: own && read.failed,
    reload: () => reload(),
    working,
    error,
    forget,
    keep: (fact: LibraryFactView) => act(() => keepFact(bot.id, fact.id)),
    remove: (fact: LibraryFactView) => act(() => forgetFact(bot.id, fact.id)),
    add: (fact: NewFact) => act(() => saveFact(bot.id, fact)),
    rollBack: () => act(() => rollBackLibrary(bot.id)),
    bringBack: () => act(() => importLibrary(bot.id)),
    forgotten,
    settleForgotten: () => setForgotten(null),
  };
}

export type MemoryLibraryState = ReturnType<typeof useMemoryLibrary>;

export function useLibrarySearch(botId: string, query: string, revision: unknown) {
  const [found, setFound] = useState<{ facts: LibraryFactView[] | null; failed: boolean }>({ facts: null, failed: false });
  const asked = query.trim();
  useEffect(() => {
    if (!asked) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      searchLibrary(botId, asked)
        .then((result) => { if (!cancelled) setFound({ facts: result.facts, failed: false }); })
        .catch(() => { if (!cancelled) setFound({ facts: null, failed: true }); });
    }, SEARCH_DELAY_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [botId, asked, revision]);
  return { facts: asked ? found.facts : null, failed: Boolean(asked) && found.failed };
}

export function useDigests(botId: string, period: DigestPeriod) {
  const [read, setRead] = useState<{ key: string; digests: DigestView[] | null; failed: boolean }>({ key: "", digests: null, failed: false });
  const key = `${botId}:${period}`;
  useEffect(() => {
    let cancelled = false;
    fetchDigests(botId, period)
      .then((result) => { if (!cancelled) setRead({ key, digests: result.digests, failed: false }); })
      .catch(() => { if (!cancelled) setRead({ key, digests: null, failed: true }); });
    return () => { cancelled = true; };
  }, [botId, period, key]);
  const current = read.key === key;
  return { digests: current ? read.digests : null, failed: current && read.failed };
}

export function useMemoryCount(bot: Pick<Bot, "id" | "memoryEnabled" | "busy">): number | null {
  const { view } = useMemoryLibrary(bot);
  return view && libraryGroups(view).reduce((total, group) => total + group.facts.length, 0);
}
