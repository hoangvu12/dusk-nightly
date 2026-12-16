export const RUN_COMMAND_TOOL = "run_command";
export const DEVICE_THREAD_CARD = "device_thread";
export const DUSK_SETTINGS_CARD = "dusk_settings";

export const APP_SETTINGS_TITLE = "app";

export const ASK_FIRST_CARDS = [RUN_COMMAND_TOOL, DEVICE_THREAD_CARD, DUSK_SETTINGS_CARD] as const;
export type AskFirstCard = typeof ASK_FIRST_CARDS[number];
