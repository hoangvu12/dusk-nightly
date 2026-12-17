import type { SharedListGap } from "../../shared/home.ts";
import type { DeviceLink } from "../device-link/link.ts";
import { indexOrder, indexRead, indexWrite, type IndexView, type OwnRows } from "./rows.ts";

const WRITE_AFTER_MS = 150;
const WATCH_WAIT_MS = 15_000;
const READ_TIMEOUT_MS = 2_500;
const RETRY_MS = 2_000;
const HOME_CHECK_MS = 200;

export function indexHome(link: Pick<DeviceLink, "devices">, chosen: string | null): string | null {
  const devices = link.devices();
  if (chosen) return chosen;
  if (!devices.some((device) => !device.self)) return null;
  return devices.filter((device) => device.online).map((device) => device.id).sort()[0] ?? null;
}

export interface HomeIndex {
  lastRead(): IndexView | null;
  gap(): SharedListGap;
  writeOwnRowsSoon(): void;
  placeBotsKeepingOthers(botIds: string[]): Promise<void>;
}

export function startHomeIndex(deps: {
  link: DeviceLink;
  home(): string | null;
  ownRows(): Promise<OwnRows>;
  changed(view: IndexView | null, before: IndexView | null): void;
}): HomeIndex {
  const { link } = deps;
  let mirror: IndexView | null = null;
  let reachedHome: string | null = null;
  let written: { home: string; rows: string } | null = null;
  let writing = false;
  let writeAgain = false;

  const take = (view: IndexView | null) => {
    const before = mirror;
    mirror = view;
    if (JSON.stringify(before) !== JSON.stringify(view)) deps.changed(view, before);
  };

  async function write(): Promise<void> {
    const home = deps.home();
    if (!home) return;
    const rows = await deps.ownRows();
    const text = JSON.stringify(rows);
    if (written?.home === home && written.rows === text) return;
    const self = link.devices().find((device) => device.self)!;
    try {
      await link.call(home, indexWrite, { device: { name: self.name, alwaysOn: self.alwaysOn }, ...rows }, { timeoutMs: READ_TIMEOUT_MS * 2 });
      written = { home, rows: text };
    } catch {
      written = null;
    }
  }
  const writeOwnRowsSoon = () => {
    if (writing) {
      writeAgain = true;
      return;
    }
    writing = true;
    void new Promise((resolve) => setTimeout(resolve, WRITE_AFTER_MS))
      .then(write)
      .catch(() => { written = null; })
      .finally(() => {
        writing = false;
        if (!writeAgain) return;
        writeAgain = false;
        writeOwnRowsSoon();
      });
  };

  async function read(home: string, after: number, waitMs: number): Promise<IndexView | null> {
    try {
      const view = await link.call(home, indexRead, { after, waitMs }, { timeoutMs: waitMs + READ_TIMEOUT_MS });
      if (deps.home() !== home) return null;
      reachedHome = home;
      take(view);
      if (!view.devices.some((device) => device.id === link.id)) {
        written = null;
        writeOwnRowsSoon();
      }
      return view;
    } catch {
      if (reachedHome === home) reachedHome = null;
      return null;
    }
  }

  async function untilHomeMoves<T>(from: string | null, work: Promise<T>): Promise<T | "moved"> {
    let check: ReturnType<typeof setInterval> | undefined;
    const moved = new Promise<"moved">((resolve) => {
      check = setInterval(() => { if (deps.home() !== from) resolve("moved"); }, HOME_CHECK_MS);
    });
    try {
      return await Promise.race([work, moved]);
    } finally {
      clearInterval(check);
    }
  }

  async function watch(): Promise<void> {
    for (;;) {
      const home = deps.home();
      if (home && written?.home !== home) writeOwnRowsSoon();
      const view = home ? await untilHomeMoves(home, read(home, mirror && reachedHome === home ? mirror.version : 0, WATCH_WAIT_MS)) : null;
      if (view === null) await untilHomeMoves(home, new Promise((resolve) => setTimeout(resolve, RETRY_MS)));
    }
  }
  void watch();

  return {
    lastRead: () => mirror,
    gap() {
      const home = deps.home();
      return !home || reachedHome === home ? null : "home-unreachable";
    },
    writeOwnRowsSoon,
    async placeBotsKeepingOthers(botIds) {
      const home = deps.home();
      if (!home) throw new Error("no Home");
      await link.call(home, indexOrder, { botIds });
      await read(home, 0, 0);
    },
  };
}
