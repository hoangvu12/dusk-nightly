import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { RotateCcw, SquarePen } from "../icons";

import { cn } from "@/lib/cn";
import { botConversations, CONVERSATION_SEARCH_FROM, filterConversations, setMainConversation } from "@/lib/bot-conversations";
import { descendantThreadIds } from "@/lib/child-threads";
import { resetConversation } from "@/lib/composer-chat-commands";
import { t } from "@/lib/i18n";
import { openBotThread } from "@/state/thread-navigation";
import { useStore, type Bot } from "@/state/store";
import { confirmConversationDelete, ConversationRows } from "./ConversationRows";
import { useNewDeviceThread } from "./DeviceMenu";
import { MENU_ITEM_SEPARATOR, MENU_LABEL, MENU_SHEET } from "./menu-recipe";
import { useMenuMotion } from "./MenuMotion";

const NEW_ITEM = "flex min-h-[34px] w-full items-center gap-2 rounded-[10px] px-2 py-1 text-left text-[13px] leading-[18px] text-ink hover:bg-ink/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus touch:min-h-11";

export function menuKeyDown(event: KeyboardEvent<HTMLDivElement>, onClose: (restoreFocus: boolean) => void) {
  if (event.key === "Escape") {
    event.stopPropagation();
    onClose(true);
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]")];
  if (!items.length) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  items[next]!.focus();
}

/** The small menu under a header crumb: the bot's conversations, main first, and New conversation at the bottom. `anchor`
 * holds the crumb and the menu, so a press outside it closes the menu and one on the crumb does not reopen it. */
export function ConversationSwitcher({ bot, open, onClose, anchor }: {
  bot: Bot;
  open: boolean;
  onClose: (restoreFocus: boolean) => void;
  anchor: RefObject<HTMLElement | null>;
}) {
  const { state, dispatch } = useStore();
  const motion = useMenuMotion(open);
  const newOnDevice = useNewDeviceThread();
  const menuRef = useRef<HTMLDivElement>(null);
  const canEdit = bot.yourAccess !== "view";
  const [query, setQuery] = useState("");
  const all = botConversations(bot);
  const searchable = all.length >= CONVERSATION_SEARCH_FROM;

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || anchor.current?.contains(event.target) || event.target.closest("[data-conversation-row-menu]")) return;
      onClose(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    // with a pointer the search takes the typing at once; a touch screen keeps its keyboard down until asked
    const search = window.matchMedia?.("(pointer: fine)").matches ? menuRef.current?.querySelector<HTMLElement>("[data-conversation-search]") : null;
    (search ?? menuRef.current?.querySelector<HTMLElement>("[aria-current=true]"))?.focus({ preventScroll: true });
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open, anchor, onClose]);

  if (!motion.shown) return null;
  const needle = searchable ? query.trim() : "";
  const nestedIds = new Set(all.flatMap((conversation) => descendantThreadIds(state.bots, conversation.threadId)));
  const conversations = needle ? filterConversations(all, needle) : all.filter((conversation) => !nestedIds.has(conversation.threadId));

  const openConversation = (threadId: string) => {
    if (threadId !== bot.threadId) openBotThread(dispatch, bot, threadId);
    onClose(false);
  };

  return (
    <div className="pointer-events-none absolute inset-x-0 top-full z-40 mt-1.5 flex justify-center">
      <div
        ref={menuRef}
        role="menu"
        data-conversation-switcher=""
        aria-label={t("botPanel.conversations.title")}
        onKeyDown={(event) => menuKeyDown(event, onClose)}
        className={cn("pointer-events-auto max-h-[min(380px,70dvh)] w-[300px] max-w-[calc(100vw-24px)] shrink-0 overflow-y-auto overscroll-contain", MENU_SHEET, motion.className)}
        {...motion.exitProps}
      >
        <div className={MENU_LABEL}>{t("botPanel.conversations.title")}</div>
        {searchable && (
          <input
            type="search"
            data-conversation-search=""
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && needle && conversations.length === 1) { event.preventDefault(); openConversation(conversations[0]!.threadId); return; }
              if (event.key !== "Escape" || !query) return;
              event.stopPropagation();
              setQuery("");
            }}
            placeholder={t("botPanel.conversations.search")}
            aria-label={t("botPanel.conversations.searchPlaceholder", { name: bot.name })}
            className="mx-0.5 mb-1 h-8 shrink-0 rounded-[10px] [&::-webkit-search-cancel-button]:appearance-none bg-ink/[0.05] px-2.5 text-[13px] leading-[18px] text-ink placeholder:text-ink-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus touch:h-10"
          />
        )}
        {needle && conversations.length === 0 && (
          <p className="px-2 py-2 text-[13px] leading-[18px] text-ink-secondary">{t("botPanel.ui.taskNoMatch", { query: needle })}</p>
        )}
        <ConversationRows
          kind="menu"
          conversations={conversations}
          childMenu={needle ? undefined : { bot, onOpened: () => onClose(false) }}
          onOpen={openConversation}
          onSetMain={canEdit ? (threadId) => setMainConversation(dispatch, bot.id, threadId) : undefined}
          onDelete={canEdit ? (conversation) => {
            onClose(true);
            void confirmConversationDelete(conversation).then((confirmed) => {
              if (confirmed) dispatch({ type: "deleteTask", botId: bot.id, threadId: conversation.threadId });
            });
          } : undefined}
          onRename={canEdit ? (threadId, title) => dispatch({ type: "renameTask", botId: bot.id, threadId, title }) : undefined}
        />
        {canEdit && (
          <>
            <div role="separator" className={MENU_ITEM_SEPARATOR} />
            <button type="button" role="menuitem" data-conversation-reset="" onClick={() => { onClose(false); void resetConversation(bot.id, bot.threadId, dispatch); }} className={NEW_ITEM}>
              <RotateCcw size={14} aria-hidden="true" className="shrink-0 text-ink-secondary" />
              <span className="truncate">{t("chat.reset.menu")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              data-conversation-new=""
              onClick={() => {
                dispatch({ type: "newTask", botId: bot.id });
                onClose(false);
              }}
              className={NEW_ITEM}
            >
              <SquarePen size={14} aria-hidden="true" className="shrink-0 text-ink-secondary" />
              <span className="truncate">{t("botPanel.conversations.new")}</span>
            </button>
            {newOnDevice && (
              <button type="button" role="menuitem" data-conversation-new-on-device="" onClick={() => { onClose(false); newOnDevice(bot.id); }} className={NEW_ITEM}>
                <SquarePen size={14} aria-hidden="true" className="shrink-0 text-ink-secondary" />
                <span className="truncate">{t("deviceMenu.newThread")}</span>
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
