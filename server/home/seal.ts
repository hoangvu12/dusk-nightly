// Security: a vault value is plain only inside a server process, never on the wire or on disk. The keys are made fresh
// each start and never written anywhere.
import { createCipheriv, createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";

export interface Sealer {
  publicKey: string;
  seal(value: unknown, theirKey: string): string;
  open(sealed: string, theirKey: string): unknown;
}

export function createSealer(): Sealer {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  const ownKey = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const secretWith = (theirKey: string) => {
    const shared = diffieHellman({ privateKey, publicKey: createPublicKey({ key: Buffer.from(theirKey, "base64"), format: "der", type: "spki" }) });
    return Buffer.from(hkdfSync("sha256", shared, Buffer.alloc(0), `dusk home ${[ownKey, theirKey].sort().join(" ")}`, 32));
  };
  return {
    publicKey: ownKey,
    seal(value, theirKey) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secretWith(theirKey), iv);
      const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
    },
    open(sealed, theirKey) {
      const bytes = Buffer.from(sealed, "base64");
      const decipher = createDecipheriv("aes-256-gcm", secretWith(theirKey), bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
    },
  };
}
