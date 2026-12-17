import type { ReactNode } from "react";

import { t } from "@/lib/i18n";
import { useOwnerRecord, type OwnerRecord } from "@/lib/owner-record";
import type { Bot, Group } from "@/state/store";

export function OwnerRecordNotice({ record, name }: { record: Exclude<OwnerRecord, "here">; name: string }) {
  return (
    <div className="flex flex-1 justify-center">
      <p role="status" className="max-w-sm px-6 py-8 text-center text-[13px] text-ink-secondary">
        {record === "reading" ? t("ownerRecord.reading") : t("ownerRecord.unreachable", { name })}
      </p>
    </div>
  );
}

export function FromOwner({ bot, group, children }: { bot?: Bot; group?: Group; children: ReactNode }) {
  const record = useOwnerRecord(bot ? "bot" : "group", bot ?? group);
  return record === "here" ? children : <OwnerRecordNotice record={record} name={(bot ?? group)!.name} />;
}
