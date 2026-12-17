import { localizedTaskTitle } from "@/lib/task-title";
import { Ellipsis, Lock, UserRound, Users } from "../icons";
import { Fragment, useCallback, useEffect, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode, type RefObject } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { usePhoneLayout } from "@/lib/use-media-query";
import { threadPathAbove, type ThreadAncestor } from "@/lib/child-threads";
import { botOpensTo, openThread, useStore, type Bot } from "@/state/store";
import { awayFromMainThread } from "@/state/thread-navigation";
import { BotAvatar } from "./Avatar";
import { Icon } from "./Icon";
import { BOT_PANEL_ID } from "./bot-panel/side-panel";
import { sharedChatAudience } from "./TeamPrivateChatsLine";
import { botConversations, conversationLabel } from "@/lib/bot-conversations";
import { ConversationSwitcher, menuKeyDown } from "./ConversationSwitcher";
import { MENU_LABEL, MENU_META, MENU_ROW, MENU_SHEET } from "./menu-recipe";
import { useMenuMotion } from "./MenuMotion";

/** The factory title a new conversation starts with. */
const UNTITLED = "New thread";

export type ChatHeadPrivacy = { kind: "private" } | { kind: "ownHelper" } | { kind: "shared"; team: string; onlyPeopleAdded?: boolean } | null;

const PRIVACY_ICONS = { private: Lock, ownHelper: UserRound, shared: Users } as const;

function privacyLabelOf(privacy: ChatHeadPrivacy): string | null {
  switch (privacy?.kind) {
    case "private": return t("team.privateHeader");
    case "ownHelper": return t("team.ownHelperHeader");
    case "shared": return sharedChatAudience(privacy.team, privacy.onlyPeopleAdded);
    default: return null;
  }
}

// grok's pill: a half-pixel ink/8 edge; under the pointer or keyboard a 3.5% ink tint, at once
const CHAT_HEAD_PILL = "chat-head-pill group relative isolate flex min-w-0 max-w-full items-center gap-2 rounded-full border-[0.5px] border-transparent bg-composer py-[7.5px] pl-[7.5px] pr-[13.5px] text-ink shadow-(--shadow-float) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:rounded-[inherit] before:bg-ink/[0.035] before:opacity-0 before:content-[''] hover:before:opacity-100 focus-visible:before:opacity-100";


/** A room in the pill: its members' faces where a bot's face goes, its name, and whether its panel is open. */
export interface ChatHeadRoom {
  name: string;
  faces: ReactNode;
  label: string;
  expanded: boolean;
}

/** A bot's chat passes `bot`, `avatar` and `privacy`; a room passes `room` alone. */
interface ChatHeadPillProps {
  bot?: Bot;
  avatar?: Pick<ComponentProps<typeof BotAvatar>, "state" | "motion" | "motionKey" | "animated">;
  privacy?: ChatHeadPrivacy;
  room?: ChatHeadRoom;
  onToggle: (event: MouseEvent<HTMLButtonElement>) => void;
}

/** Simple mode's whole chat header: the bot's face and name in one pill, which opens and closes the bot panel. Away from
 * the bot's main conversation it also names the one on screen; a team chat says who can read it with one quiet glyph.
 * No dot: the sidebar says which of the bot's other conversations need a look. A room's header is the same pill with
 * its members' faces. */
export function ChatHeadPill({ bot, avatar, privacy = null, room, onToggle }: ChatHeadPillProps) {
  const { state } = useStore();
  const open = room ? room.expanded : state.settingsOpen;
  const privacyLabel = privacyLabelOf(privacy);
  const PrivacyIcon = privacy ? PRIVACY_ICONS[privacy.kind] : Users;
  const shown = bot?.tasks?.find((task) => task.threadId === bot.threadId);
  const title = shown?.title;
  // Simple mode calls an untitled conversation what it is, never a "thread"; a teammate's work is never named as one.
  const conversation = !bot ? null : !awayFromMainThread(bot) || shown?.openedBy?.kind === "work" ? (privacy?.kind === "shared" ? t("task.sharedChat") : null)
    : !title || title === UNTITLED ? t("task.untitledConversation") : localizedTaskTitle(title);
  const label = room ? room.label : t("chat.openProfileAria", { name: bot?.name ?? "" });
  const conversations = bot ? botConversations(bot) : [];
  const ancestors = bot && !room ? threadPathAbove(state.bots, state.groups, bot.threadId) : [];
  const namesConversation = bot && !room && (conversations.length > 1 || ancestors.length > 0);
  if (namesConversation) {
    const current = conversations.find((entry) => entry.current);
    const crumb = conversation ?? (ancestors.length > 0 ? conversationLabel({ main: false, title: title ?? "" })
      : privacy?.kind === "shared" ? t("task.sharedChat") : conversationLabel(current ?? { main: true, title: "" }));
    return <ChatHeadPathPill bot={bot} avatar={avatar} privacy={privacy} privacyLabel={privacyLabel} open={open} label={conversation ? `${label}, ${crumb}` : label} crumb={crumb} ancestors={ancestors} onToggle={onToggle} />;
  }
  return (
    <button
      type="button"
      data-chathead-pill
      data-tour={bot ? "bot-pill" : undefined}
      onClick={onToggle}
      aria-label={conversation ? `${label}, ${conversation}` : label}
      aria-expanded={open}
      aria-controls={open && bot ? BOT_PANEL_ID : undefined}
      className={CHAT_HEAD_PILL}
    >
      {room ? room.faces : bot && <BotAvatar bot={bot} size={24} {...avatar} />}
      <span dir="auto" className="min-w-0 truncate text-[14px] font-medium leading-5">{room ? room.name : bot?.name}</span>
      {conversation && (
        <>
          <Icon name="chevron-right" size={12} className="shrink-0 text-ink/[0.56]" />
          <span data-chathead-conversation dir="auto" className="min-w-0 max-w-[180px] truncate text-[14px] font-medium leading-5 text-ink-secondary">{conversation}</span>
        </>
      )}
      {privacyLabel && (
        <span data-chathead-privacy={privacy?.kind} title={privacyLabel} className="flex shrink-0 text-ink-tertiary">
          <PrivacyIcon size={13} aria-hidden="true" />
          <span className="sr-only">{privacyLabel}</span>
        </span>
      )}
    </button>
  );
}

const GROUP = "chat-head-group relative flex min-w-0 max-w-full items-center rounded-full border-[0.5px] border-transparent bg-composer text-ink shadow-(--shadow-float)";
const HALF = "chat-head-pill group relative isolate flex min-w-0 items-center gap-2 rounded-full py-[7.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus";
const SEPARATOR = <Icon name="chevron-right" size={12} className="pointer-events-none shrink-0 text-ink/[0.56]" />;

const levelName = (level: ThreadAncestor) => {
  const main = level.ownerBot ? botOpensTo(level.ownerBot) === level.address.threadId : false;
  return main || level.title ? conversationLabel({ main, title: level.title ?? "" }) : t("threads.elsewhere");
};
const otherBot = (level: ThreadAncestor, bot: Bot) => (level.ownerBot && level.ownerBot.id !== bot.id ? level.ownerBot.name : null);

function ChatHeadPathPill({ bot, avatar, privacy, privacyLabel, open, label, crumb, ancestors, onToggle }: {
  bot: Bot;
  avatar: ChatHeadPillProps["avatar"];
  privacy: ChatHeadPrivacy;
  privacyLabel: string | null;
  open: boolean;
  label: string;
  crumb: string;
  ancestors: ThreadAncestor[];
  onToggle: ChatHeadPillProps["onToggle"];
}) {
  const { state, dispatch } = useStore();
  const [menu, setMenu] = useState<"switcher" | "levels" | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const fold = useRef<HTMLDivElement>(null);
  const crumbButton = useRef<HTMLButtonElement>(null);
  const PrivacyIcon = privacy ? PRIVACY_ICONS[privacy.kind] : Users;
  const closeSwitcher = useCallback((restoreFocus: boolean) => {
    setMenu(null);
    if (restoreFocus) crumbButton.current?.focus();
  }, []);
  const closeLevels = useCallback((restoreFocus: boolean) => {
    setMenu(null);
    if (restoreFocus) fold.current?.querySelector("button")?.focus();
  }, []);
  const phone = usePhoneLayout();
  const folded = phone ? [] : ancestors.slice(0, -1);
  const shown = phone ? [] : ancestors.slice(-1);
  return (
    <div ref={anchor} className="relative flex min-w-0 max-w-full justify-center">
      <div className={GROUP} data-chathead-group="">
        <button
          type="button"
          data-chathead-pill
          data-tour="bot-pill"
          onClick={onToggle}
          aria-label={label}
          aria-expanded={open}
          aria-controls={open ? BOT_PANEL_ID : undefined}
          className={cn(HALF, "shrink-0 pl-[7.5px] pr-2")}
        >
          <BotAvatar bot={bot} size={24} {...avatar} />
          <span dir="auto" className="min-w-0 max-w-[160px] truncate text-[14px] font-medium leading-5">{bot.name}</span>
        </button>
        {folded.length > 0 && (
          <>
            {SEPARATOR}
            <div ref={fold} className="relative flex shrink-0 items-center self-stretch">
              <button
                type="button"
                data-chathead-fold
                onClick={() => setMenu((value) => (value === "levels" ? null : "levels"))}
                aria-label={t("threads.hiddenLevels")}
                aria-haspopup="menu"
                aria-expanded={menu === "levels"}
                className={cn(HALF, "px-2 text-ink-secondary")}
              >
                <span className="flex h-5 items-center"><Ellipsis size={16} aria-hidden="true" /></span>
              </button>
              <HiddenLevels levels={folded} bot={bot} open={menu === "levels"} onClose={closeLevels} anchor={fold} />
            </div>
          </>
        )}
        {shown.map((level) => (
          <Fragment key={level.address.threadId}>
            {SEPARATOR}
            <button
              type="button"
              data-chathead-ancestor={level.address.threadId}
              onClick={() => openThread(dispatch, level.address, state)}
              title={levelName(level)}
              aria-label={t("chat.openThread", { title: levelName(level) })}
              className={cn(HALF, "px-2")}
            >
              <span dir="auto" className="min-w-0 max-w-[160px] truncate text-[14px] leading-5 text-ink-secondary">{levelName(level)}</span>
              {otherBot(level, bot) && <span className="shrink-0 text-[14px] leading-5 text-ink-tertiary">{otherBot(level, bot)}</span>}
            </button>
          </Fragment>
        ))}
        {SEPARATOR}
        <button
          ref={crumbButton}
          type="button"
          data-chathead-crumb
          onClick={() => setMenu((value) => (value === "switcher" ? null : "switcher"))}
          title={crumb}
          aria-label={t("chat.conversations.switch", { name: crumb })}
          aria-haspopup="menu"
          aria-expanded={menu === "switcher"}
          className={cn(HALF, "min-w-0 pl-2 pr-[13.5px] tracking-[0.01em]")}
        >
          {phone && ancestors.length > 0 && (
            <>
              <Ellipsis size={16} aria-hidden="true" className="shrink-0 text-ink-secondary" />
              {SEPARATOR}
            </>
          )}
          <span data-chathead-conversation dir="auto" className={cn("min-w-0 max-w-[240px] truncate text-[14px] font-medium leading-5", ancestors.length > 0 ? "text-ink" : "text-ink-secondary")}>{crumb}</span>
          {privacyLabel && (
            <span data-chathead-privacy={privacy?.kind} title={privacyLabel} className="flex shrink-0 text-ink-tertiary">
              <PrivacyIcon size={13} aria-hidden="true" />
              <span className="sr-only">{privacyLabel}</span>
            </span>
          )}
        </button>
      </div>
      <ConversationSwitcher bot={bot} open={menu === "switcher"} onClose={closeSwitcher} anchor={anchor} />
    </div>
  );
}

function HiddenLevels({ levels, bot, open, onClose, anchor }: {
  levels: ThreadAncestor[];
  bot: Bot;
  open: boolean;
  onClose: (restoreFocus: boolean) => void;
  anchor: RefObject<HTMLElement | null>;
}) {
  const { state, dispatch } = useStore();
  const motion = useMenuMotion(open);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !anchor.current?.contains(event.target)) onClose(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    menuRef.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [open, anchor, onClose]);
  if (!motion.shown) return null;
  return (
    <div
      ref={menuRef}
      role="menu"
      data-chathead-levels=""
      aria-label={t("threads.hiddenLevels")}
      onKeyDown={(event) => menuKeyDown(event, onClose)}
      className={cn("absolute -left-1.5 top-full z-40 mt-1.5 w-max min-w-[180px] max-w-[min(300px,calc(100vw-24px))]", MENU_SHEET, motion.className)}
      {...motion.exitProps}
    >
      <div className={MENU_LABEL}>{t("threads.hiddenLevels")}</div>
      {levels.map((level) => (
        <button
          key={level.address.threadId}
          type="button"
          role="menuitem"
          data-chathead-level={level.address.threadId}
          onClick={() => {
            onClose(false);
            openThread(dispatch, level.address, state);
          }}
          title={levelName(level)}
          className={MENU_ROW}
        >
          <span dir="auto" className="min-w-0 flex-1 truncate">{levelName(level)}</span>
          {otherBot(level, bot) && <span className={MENU_META}>{otherBot(level, bot)}</span>}
        </button>
      ))}
    </div>
  );
}
