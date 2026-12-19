import { useState } from "react";
import { AnimatePresence } from "motion/react";

import { t } from "@/lib/i18n";
import { shortPath } from "@/lib/short-path";
import { api, useStore, type Group } from "@/state/store";
import { FolderPathDialog } from "../bot-panel/modals/FolderModal";
import { InstructionsCard } from "../bot-panel/modals/InstructionsModal";
import { useDesktopCapabilities } from "../DesktopCapabilities";
import { chatKeepsOtherFolder } from "../RoomWorkingFolder";
import { Card, CheckRow, FormDialog, FormField, NavRow, NoteRow, SheetPane } from "../ListRows";
import { textFieldCls } from "../ui/GrokDialog";
import { friendlyError } from "@/lib/plain-error";

export type RoomDialog = "folder" | "instructions" | "about";

// unsaved instructions per room, kept until saved or the app reloads, as the bot's are
const drafts = new Map<string, string>();

/** The room's instructions in the bot Instructions card: a draft until Save, kept for the session when it closes. */
export function RoomInstructionsModal({ group }: { group: Group; onClose: () => void }) {
  const { dispatch } = useStore();
  const saved = group.bulletin;
  const [draft, setDraftState] = useState(() => drafts.get(group.id) ?? saved);
  const [justSaved, setJustSaved] = useState(false);
  const canSave = draft !== saved;

  const setDraft = (value: string) => {
    if (value === saved) drafts.delete(group.id);
    else drafts.set(group.id, value);
    setDraftState(value);
    setJustSaved(false);
  };
  const save = () => {
    if (!canSave) return;
    dispatch({ type: "patchGroup", groupId: group.id, patch: { bulletin: draft } });
    drafts.delete(group.id);
    setJustSaved(true);
  };

  return (
    <SheetPane data-panel-modal="instructions" title={t("room.panel.instructions")}>
      <InstructionsCard
        label={t("room.panel.instructionsHint")}
        placeholder={t("botPanel.ui.roomBulletinPlaceholder")}
        dir="auto"
        value={draft}
        onChange={setDraft}
        onSave={save}
        canSave={canSave}
        saved={justSaved && !canSave}
      />
    </SheetPane>
  );
}

/** Where every bot in the room runs its shell and file tools, as the bot's Working folder page. The server checks the
 * path, so a folder is saved straight to it and only lands here once accepted. */
export function RoomFolderModal({ group }: { group: Group; onClose: () => void }) {
  const { capabilities } = useDesktopCapabilities();
  const home = capabilities.host?.homeDir;
  const canPick = typeof window !== "undefined" && Boolean(window.duskDesktop?.pickFolder);
  const cwd = group.cwd;
  const keepsOther = chatKeepsOtherFolder(group);
  const [typing, setTyping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (next: string | null): Promise<string | null> => {
    setSaving(true);
    setError(null);
    try {
      await api(`/api/groups/${group.id}`, { method: "PATCH", body: JSON.stringify({ cwd: next }) });
      return null;
    } catch (e) {
      const message = friendlyError(e);
      setError(message);
      return message;
    } finally {
      setSaving(false);
    }
  };
  const pick = async () => {
    const path = await window.duskDesktop?.pickFolder?.(group.cwd);
    if (path) void save(path);
  };

  return (
    <SheetPane data-panel-modal="folder" title={t("room.folder.title")}>
      <Card data-sheet-group="folder" footnote={keepsOther ? <span data-folder-locked>{t("room.folder.lockedChat")}</span> : undefined}>
        <div role="radiogroup" aria-label={t("room.folder.title")} className="contents">
          <CheckRow
            role="radio"
            data-panel-choice="own"
            title={t("room.folder.own")}
            hint={t("room.panel.folder.ownHint")}
            checked={!cwd}
            disabled={saving}
            onClick={() => { if (group.cwd) void save(null); }}
          />
          <CheckRow
            role="radio"
            data-panel-choice="pick"
            title={t("room.panel.folder.pick")}
            hint={cwd ? <span title={cwd}>{shortPath(cwd, home)}</span> : t("botPanel.folder.pickHint")}
            checked={Boolean(cwd)}
            disabled={saving}
            onClick={() => (canPick ? void pick() : setTyping(true))}
          />
        </div>
        {error && !typing && <NoteRow tone="warn">{error}</NoteRow>}
      </Card>
      <AnimatePresence>{typing && <FolderPathDialog key="folder-path-dialog" title={t("room.folder.title")} initial={group.cwd ?? ""} saving={saving} error={error} onSave={save} onClose={() => setTyping(false)} />}</AnimatePresence>
    </SheetPane>
  );
}

/** The room's name and short description as rows, edited together in one small form. */
export function RoomAboutModal({ group }: { group: Group; onClose: () => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <SheetPane data-panel-modal="about" title={t("room.panel.about")}>
      <Card data-sheet-group="about">
        <NavRow data-sheet-row="name" title={t("botPanel.ui.botSettingsSimpleName")} value={group.name} onClick={() => setEditing(true)} />
        <NavRow data-sheet-row="description" title={t("botPanel.ui.presetShareDescription")} value={group.description || t("room.panel.descriptionHint")} onClick={() => setEditing(true)} />
      </Card>
      <AnimatePresence>{editing && <RoomAboutDialog key="room-about-dialog" group={group} onClose={() => setEditing(false)} />}</AnimatePresence>
    </SheetPane>
  );
}

function RoomAboutDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const { dispatch } = useStore();
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description ?? "");
  const trimmed = { name: name.trim(), description: description.trim() };
  const changed = trimmed.name !== group.name || trimmed.description !== (group.description ?? "");
  return (
    <FormDialog
      data-panel-modal="room-about-form"
      title={t("room.panel.about")}
      canSave={Boolean(trimmed.name) && changed}
      onSave={() => {
        dispatch({ type: "patchGroup", groupId: group.id, patch: trimmed });
        onClose();
      }}
      onClose={onClose}
      nativeForm={{
        fields: [
          {
            id: "name",
            label: t("botPanel.ui.botSettingsSimpleName"),
            value: group.name,
            required: true,
            autoFocus: true,
          },
          {
            id: "description",
            label: t("botPanel.ui.presetShareDescription"),
            value: group.description ?? "",
            placeholder: t("room.panel.descriptionHint"),
          },
        ],
        onSaved: (values) => {
          const next = { name: (values.name ?? "").trim(), description: (values.description ?? "").trim() };
          if (next.name && (next.name !== group.name || next.description !== (group.description ?? ""))) {
            dispatch({ type: "patchGroup", groupId: group.id, patch: next });
          }
        },
      }}
    >
      <FormField label={t("botPanel.ui.botSettingsSimpleName")}>
        <input data-autofocus dir="auto" value={name} onChange={(event) => setName(event.target.value)} className={textFieldCls} />
      </FormField>
      <FormField label={t("botPanel.ui.presetShareDescription")}>
        <input dir="auto" value={description} placeholder={t("room.panel.descriptionHint")} onChange={(event) => setDescription(event.target.value)} className={textFieldCls} />
      </FormField>
    </FormDialog>
  );
}
