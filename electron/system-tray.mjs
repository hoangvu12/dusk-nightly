/** The tray icon in `resourcesDir`: on macOS a template image (Electron loads its @2x beside it), elsewhere the tako in
 * white for a dark system and in black for a light one. */
export function trayIcon(nativeImage, resourcesDir, platform = process.platform, dark = false) {
  if (platform !== "darwin") return nativeImage.createFromPath(`${resourcesDir}/tray-${dark ? "white" : "black"}.png`).resize({ width: 20, height: 20 });
  const image = nativeImage.createFromPath(`${resourcesDir}/trayTemplate.png`);
  image.setTemplateImage(true);
  return image;
}

export const hasSystemTray = (platform = process.platform) => platform === "win32" || platform === "linux";

// GNOME shows StatusNotifierItem icons only with the AppIndicator extension, so a Linux window hidden on close could be unreachable.
export const closesToTray = (platform = process.platform) => platform === "win32";

// Retain the Windows notification-area identity across app restarts.
export function createSystemTray({ Tray, Menu, nativeImage, nativeTheme, resourcesDir, platform, getWindow, onQuit }) {
  const icon = () => trayIcon(nativeImage, resourcesDir, platform, nativeTheme.shouldUseDarkColors);
  const tray = new Tray(icon(), "889af657-21b5-4ec9-b5d0-cb798cbdfd30");
  const followTheme = () => { if (!tray.isDestroyed()) tray.setImage(icon()); };
  nativeTheme.on("updated", followTheme);
  let hidden = false;
  const show = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return false;
    hidden = false;
    win.setSkipTaskbar(false);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return true;
  };
  tray.setToolTip("Takodachi");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Takodachi", click: show },
    { type: "separator" },
    { label: "Quit Takodachi", click: onQuit },
  ]));
  tray.on("click", show);
  tray.on("double-click", show);
  return {
    show,
    hide(win) { hidden = true; win.setSkipTaskbar(true); win.hide(); },
    isHidden() { return hidden; },
    windowShown(win) { hidden = false; win.setSkipTaskbar(false); },
    destroy() { nativeTheme.off("updated", followTheme); if (!tray.isDestroyed()) tray.destroy(); },
  };
}
