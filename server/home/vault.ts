import { z } from "zod";

import type { DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import { SavedSecretsUnavailable } from "../saved-secrets.ts";
import { createSealer } from "./seal.ts";

export const HOME_OFFLINE = "Home is offline, so the Vault can't be read until it is back.";

export class HomeOffline extends Error {
  readonly status = 503;
  constructor() {
    super(HOME_OFFLINE);
    this.name = "HomeOffline";
  }
}

type Op = (...args: never[]) => unknown;
export type Ops = Record<string, Op>;
export type Vault<T extends Ops> = { [K in keyof T]: (...args: Parameters<T[K]>) => Promise<Awaited<ReturnType<T[K]>>> };

export interface HomeState {
  home: string | null;
  isHome: boolean;
}

const vaultKey = linkRoute("home-vault-key", z.object({}), z.object({ key: z.string() }));
const vaultCall = linkRoute("home-vault", z.object({ key: z.string(), sealed: z.string() }), z.object({ sealed: z.string() }));
const callSchema = z.object({ op: z.string(), args: z.array(z.unknown()) });
const answerSchema = z.union([z.object({ value: z.unknown() }), z.object({ error: z.string(), unavailable: z.boolean() })]);

export function localVault<T extends Ops>(ops: T): Vault<T> {
  return Object.fromEntries(Object.entries(ops).map(([name, op]) => [name, async (...args: never[]) => op(...args)])) as unknown as Vault<T>;
}

export interface HomeVault {
  runOnHome<T extends Ops>(ops: T): Vault<T>;
  serve(link: DeviceLink, home: () => HomeState): void;
}

export function homeVault(): HomeVault {
  const sealer = createSealer();
  const homeKeys = new Map<string, string>();
  const all = new Map<string, Op>();
  let linked: { link: DeviceLink; home: () => HomeState } | null = null;

  function serve(link: DeviceLink, home: () => HomeState): void {
    linked = { link, home };
    link.handle(vaultKey, async () => {
      if (!home().isHome) throw new DeviceLinkError(409, "This device is not Home.");
      return { key: sealer.publicKey };
    });
    link.handle(vaultCall, async ({ key, sealed }) => {
      if (!home().isHome) throw new DeviceLinkError(409, "This device is not Home.");
      let call: z.infer<typeof callSchema>;
      try {
        call = callSchema.parse(sealer.open(sealed, key));
      } catch {
        throw new DeviceLinkError(400, "The call was not sealed for this Home.");
      }
      const op = all.get(call.op);
      if (!op) throw new DeviceLinkError(404, `No vault op ${call.op}.`);
      try {
        return { sealed: sealer.seal({ value: await op(...call.args as never[]) ?? null }, key) };
      } catch (error) {
        return { sealed: sealer.seal({ error: (error as Error).message, unavailable: error instanceof SavedSecretsUnavailable }, key) };
      }
    });
  }

  async function keyOf(link: DeviceLink, home: string, fresh: boolean): Promise<string> {
    const known = homeKeys.get(home);
    if (known && !fresh) return known;
    const { key } = await link.call(home, vaultKey, {}, { timeoutMs: 10_000 });
    homeKeys.set(home, key);
    return key;
  }

  async function remote(link: DeviceLink, home: string, op: string, args: unknown[]): Promise<unknown> {
    if (!link.devices().some((device) => device.id === home && device.online)) throw new HomeOffline();
    let answer: z.infer<typeof answerSchema> | null = null;
    try {
      for (const fresh of [false, true]) {
        const key = await keyOf(link, home, fresh);
        try {
          const { sealed } = await link.call(home, vaultCall, { key: sealer.publicKey, sealed: sealer.seal({ op, args }, key) });
          answer = answerSchema.parse(sealer.open(sealed, key));
          break;
        } catch (error) {
          if (fresh || !(error instanceof DeviceLinkError) || error.status !== 400) throw error;
        }
      }
    } catch (error) {
      if (error instanceof DeviceLinkError && error.status !== 404) throw new HomeOffline();
      throw error;
    }
    if (answer && "value" in answer) return answer.value;
    throw answer?.unavailable ? new SavedSecretsUnavailable() : new Error(answer?.error);
  }

  return {
    serve,
    runOnHome<T extends Ops>(ops: T): Vault<T> {
      return Object.fromEntries(Object.entries(ops).map(([name, op]) => {
        if (all.has(name)) throw new Error(`vault op ${name} is defined twice`);
        all.set(name, op);
        return [name, async (...args: never[]) => {
          const state = linked?.home();
          return !linked || !state?.home || state.isHome ? op(...args) : remote(linked.link, state.home, name, args);
        }];
      })) as unknown as Vault<T>;
    },
  };
}
