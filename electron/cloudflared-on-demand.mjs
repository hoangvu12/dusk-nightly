import { spawn } from "node:child_process";
import path from "node:path";

import { resolveCloudflaredBinary } from "./managed-companion-tunnel.mjs";

let download = null;

export function connectorOnceFound(find, create) {
  let kept = null;
  return async () => {
    if (kept) return kept;
    const binaryPath = await find();
    if (kept) return kept;
    const connector = create(binaryPath);
    if (binaryPath) kept = connector;
    return connector;
  };
}

export function bundledOrDownloadedCloudflared({ isPackaged, resourcesPath, appPath, userData, log }) {
  const found = resolveCloudflaredBinary({ isPackaged, resourcesPath, appPath });
  if (found || !isPackaged) return Promise.resolve(found);
  const downloaded = () => resolveCloudflaredBinary({ isPackaged: false, appPath: userData, environment: {} });
  if (downloaded()) return Promise.resolve(downloaded());
  download ??= new Promise((resolve) => {
    log("downloading cloudflared for the phone's secure access");
    const child = spawn(process.execPath, [path.join(resourcesPath, "server", "prepare-cloudflared.js"), "--current", "--root", userData], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    let output = "";
    child.stderr.on("data", (chunk) => { output = `${output}${chunk}`.slice(-2_000); });
    child.on("error", (error) => {
      log(`cloudflared download failed: ${error.message}`);
      resolve(null);
    });
    child.on("exit", (code) => {
      if (code !== 0) log(`cloudflared download failed (exit ${code}): ${output.trim()}`);
      resolve(downloaded());
    });
  }).finally(() => { download = null; });
  return download;
}
