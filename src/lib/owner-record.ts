import { useEffect, useRef, useState } from "react";

import { api, useStore, type Bot } from "@/state/store";
import { withTaskSettings } from "@/state/thread-stamps";

export type OwnerRecord = "here" | "reading" | "unreachable";

export function useOwnerRecord(bot: Pick<Bot, "id" | "threadId" | "tasks" | "fromIndex" | "deviceOffline"> | undefined): OwnerRecord {
  const { dispatch } = useStore();
  const [unreachable, setUnreachable] = useState(false);
  const listed = useRef(bot);
  listed.current = bot;

  useEffect(() => {
    if (!bot?.fromIndex) return;
    let current = true;
    setUnreachable(false);
    api<{ bot: Bot }>(`/api/bots/${encodeURIComponent(bot.id)}`).then(({ bot: record }) => {
      if (!current) return;
      const { messages: _messages, hasMore: _hasMore, activeLeafId: _leaf, previewMessages: _preview, defaultBot: _default, sidebarHidden: _hidden, chiefOfStaff: _chief, ...settings } = record;
      const shown = listed.current ?? record;
      dispatch({ type: "botPatched", bot: { ...settings, threadId: shown.threadId, tasks: withTaskSettings(record.tasks, shown.tasks ?? []) } });
    }, () => { if (current) setUnreachable(true); });
    return () => { current = false; };
  }, [bot?.id, bot?.fromIndex, bot?.deviceOffline, dispatch]);

  return !bot?.fromIndex ? "here" : unreachable ? "unreachable" : "reading";
}
