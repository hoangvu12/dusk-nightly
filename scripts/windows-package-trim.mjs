import { readdir, rm } from "node:fs/promises";
import path from "node:path";

export const WINDOWS_LEFT_OUT = [
  "android-platform-tools",
  "cloudflared",
  "duckdb/node_modules/onnxruntime-common",
  "duckdb/node_modules/onnxruntime-node",
];

const COMPILER_OUTPUT = ["apps", "scripts", "server", "shared", "src"];

export async function trimWindowsPackage(resources, required) {
  for (const entry of WINDOWS_LEFT_OUT) await rm(path.join(resources, entry), { recursive: true, force: true });
  let server = [];
  try {
    server = await readdir(path.join(resources, "server"));
  } catch (error) {
    if (error?.code !== "ENOENT" || required) throw error;
  }
  const compiled = COMPILER_OUTPUT.filter((name) => server.includes(name));
  if (compiled.length) throw new Error(`The packaged server carries tsc output beside its bundles: ${compiled.join(", ")}`);
}
