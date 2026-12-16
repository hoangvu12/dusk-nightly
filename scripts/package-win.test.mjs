import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { AZURE_CREDENTIAL_VARIABLES, AZURE_SIGNING_VARIABLES, winSigningArgs } from "./package-win.mjs";
import { CLOUDFLARED_ASSETS } from "./prepare-cloudflared.mjs";

const builder = createRequire(createRequire(import.meta.url).resolve("electron-builder/package.json"));
builder("app-builder-lib");
const { WinPackager } = builder("app-builder-lib/out/winPackager");
const config = builder("js-yaml").load(readFileSync(new URL("../build/electron-builder.yml", import.meta.url), "utf8"));
const signs = (file) => WinPackager.prototype.shouldSignFile.call({ platformSpecificBuildOptions: config.win }, file, true);

const azure = Object.fromEntries([...Object.values(AZURE_SIGNING_VARIABLES), ...AZURE_CREDENTIAL_VARIABLES].map((name) => [name, `${name}-value`]));

describe("windows signing", () => {
  it("builds unsigned when no signing identity is set", () => {
    expect(winSigningArgs({})).toEqual([]);
    expect(winSigningArgs({ WIN_CSC_LINK: "cert", WIN_CSC_KEY_PASSWORD: "pw" })).toEqual([]);
  });

  it("turns on Azure Artifact Signing only when every value is set", () => {
    expect(winSigningArgs({ ...azure, WIN_PUBLISHER_NAME: "dusk bot, Inc." })).toEqual([
      "-c.win.azureSignOptions.endpoint=AZURE_SIGNING_ENDPOINT-value",
      "-c.win.azureSignOptions.codeSigningAccountName=AZURE_SIGNING_ACCOUNT-value",
      "-c.win.azureSignOptions.certificateProfileName=AZURE_SIGNING_PROFILE-value",
      "-c.win.azureSignOptions.publisherName=dusk bot, Inc.",
    ]);
    expect(() => winSigningArgs({ ...azure, AZURE_CLIENT_SECRET: "" })).toThrow(/missing AZURE_CLIENT_SECRET/);
  });

  it("signs the app, installer and uninstaller, never the pinned cloudflared", () => {
    for (const file of ["Dusk Bot.exe", "DuskBot-0.2.25-setup.exe", "__uninstaller-nsis-duskbot.exe", "elevate.exe"]) {
      expect(signs(file), file).toBe(true);
    }
    expect(signs("C:\\r\\resources\\cloudflared\\cloudflared.exe")).toBe(false);
    expect(CLOUDFLARED_ASSETS["win32-x64"].binarySha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("the windows package", () => {
  const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;

  it("ships no automation browser, no computer-use driver and no computer-use SDK", () => {
    const shipped = [...config.extraResources, ...config.win.extraResources].flatMap((entry) => [entry.from, entry.to]);
    expect(shipped.filter((path) => /browser|cua/.test(path))).toEqual([]);
  });

  it("builds neither of them on the way", () => {
    const steps = `${scripts["package:win"]} && ${scripts["package:prepare"]}`;
    expect(steps).not.toMatch(/build:browser|build:cua/);
    expect(readFileSync(new URL("./stage-win-cross.mjs", import.meta.url), "utf8")).not.toMatch(/prepare-cua|stageBrowserTarget/);
  });
});
