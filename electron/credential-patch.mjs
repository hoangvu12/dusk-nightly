// What saving a credential from the desktop changes in the server config, by credential name.
export const CREDENTIAL_PATCH = {
  composioApiKey: (value) => ({ composio: { apiKey: value } }),
  xaiApiKey: (value) => ({ xai: { key: value } }),
  opencodeGoApiKey: (value) => ({ opencodeGo: { apiKey: value } }),
  ttsKey: (value) => ({ tts: { key: value } }),
  fishAudioKey: (value) => ({ tts: { fishKey: value } }),
  geminiTtsKey: (value) => ({ tts: { geminiKey: value } }),
  deepgramKey: (value) => ({ tts: { deepgramKey: value } }),
  cartesiaKey: (value) => ({ tts: { cartesiaKey: value } }),
  assemblyAiKey: (value) => ({ tts: { assemblyAiKey: value } }),
  jevApiKey: (value) => ({ decider: { key: value } }),
  openrouterDeciderKey: (value) => ({ decider: { openrouterKey: value } }),
  gatewayDeciderKey: (value) => ({ decider: { gatewayKey: value } }),
  workersAiToken: (value) => ({ decider: { workersAiToken: value } }),
  openaiImageApiKey: (value) => ({ imageGen: { key: value } }),
  customImageApiKey: (value) => ({ imageGen: { customApiKey: value } }),
  openaiLiveKey: (value) => ({ live: { key: value } }),
  tregApiKey: (value) => ({ treg: { key: value } }),
};

export function receiveComposioKeyCleared(message, clear) {
  if (message?.type !== "duskbot:composio-key-cleared") return false;
  void clear();
  return true;
}

/** Electron 43's ipcMain.handle sends a thrown error to the page as its toString(), so a key the provider refused travels as its name. */
export function credentialSaveError(status, body) {
  const error = new Error(body?.error || `Could not save credential (HTTP ${status})`);
  if (body?.code === "key_rejected") error.name = "KeyRejected";
  return error;
}
