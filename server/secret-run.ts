import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { constants } from "node:os";

const MASK = Buffer.from("••••••");
const PLACEHOLDER = "⟦dusk:";

function fail(message: string): never {
  process.stderr.write(`dusk-secret: ${message}\n`);
  process.exit(126);
}

function chunkSafeMasker(forms: Buffer[], out: NodeJS.WritableStream) {
  const splitValueTail = Math.max(0, ...forms.map((form) => form.length - 1));
  let pending: Buffer = Buffer.alloc(0);
  const scrub = (data: Buffer): Buffer => {
    for (const form of forms) {
      for (let at = data.indexOf(form); at !== -1; at = data.indexOf(form, at + MASK.length)) {
        data = Buffer.concat([data.subarray(0, at), MASK, data.subarray(at + form.length)]);
      }
    }
    return data;
  };
  return {
    push(chunk: Buffer) {
      const data = scrub(Buffer.concat([pending, chunk]));
      const cut = Math.max(0, data.length - splitValueTail);
      if (cut) out.write(data.subarray(0, cut));
      pending = data.subarray(cut);
    },
    end() {
      if (pending.length) out.write(scrub(pending));
      pending = Buffer.alloc(0);
    },
  };
}

async function resolve(argv: string[], env: Record<string, string>): Promise<{ argv: string[]; env: Record<string, string>; mask: string[] }> {
  const url = process.env.DUSK_PLACEHOLDER_URL ?? "";
  const file = process.env.DUSK_PLACEHOLDER_FILE ?? "";
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || !file) fail("this shell was not started by dusk, so it can't use Vault secrets.");
  let token = "";
  try { token = readFileSync(file, "utf8").trim(); } catch {}
  if (!token) fail("this turn's access to the Vault is gone. Try again in a new turn.");
  let response: Response;
  try {
    response = await fetch(`${url}/api/internal/secret-run`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ argv, env }),
    });
  } catch {
    fail("dusk could not be reached, so nothing was run.");
  }
  const body = await response.json().catch(() => null) as { argv?: string[]; env?: Record<string, string>; mask?: string[]; error?: string } | null;
  if (!response.ok || !body?.argv) fail(body?.error ?? `dusk refused the secrets (HTTP ${response.status}), so nothing was run.`);
  return { argv: body.argv, env: body.env ?? {}, mask: body.mask ?? [] };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (!args.length) fail("usage: dusk-secret <command> [args…], with ⟦dusk:…⟧ placeholders from use_secret in its arguments or environment.");
  const wanted = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1]?.includes(PLACEHOLDER) === true));
  const resolved = args.some((arg) => arg.includes(PLACEHOLDER)) || Object.keys(wanted).length ? await resolve(args, wanted) : { argv: args, env: {}, mask: [] };
  const forms = resolved.mask.map((form) => Buffer.from(form)).filter((form) => form.length > 0).sort((a, b) => b.length - a.length);
  const [command, ...rest] = resolved.argv;
  const child = spawn(command!, rest, { env: { ...process.env, ...resolved.env }, stdio: ["inherit", "pipe", "pipe"] });
  const out = chunkSafeMasker(forms, process.stdout);
  const err = chunkSafeMasker(forms, process.stderr);
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
  child.on("error", (error: NodeJS.ErrnoException) => fail(error.code === "ENOENT" ? `${args[0]} was not found.` : `${args[0]} could not start.`));
  child.on("close", (code, signal) => {
    out.end();
    err.end();
    process.exitCode = code ?? 128 + (signal ? constants.signals[signal] : 0);
  });
}

void main();
