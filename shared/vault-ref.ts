export const VAULT_REF_ADDRESS = "duskbot://vault/";

const NAME = /^[\p{L}\p{N}_ .-]{1,80}$/u;
const REF = /\[[^\]\n]{1,80}\]\(duskbot:\/\/vault\/([^)\s]{1,240})\)/gu;

export const vaultSecretName = (name: string): boolean => NAME.test(name);

export const vaultRef = (name: string): string => `[${name}](${VAULT_REF_ADDRESS}${encodeURIComponent(name)})`;

function nameAt(address: string): string | null {
  try {
    const name = decodeURIComponent(address);
    return vaultSecretName(name) ? name : null;
  } catch {
    return null;
  }
}

export function splitVaultRefs(text: string): Array<{ text: string; name?: string }> {
  const spans: Array<{ text: string; name?: string }> = [];
  let end = 0;
  for (const found of text.matchAll(REF)) {
    const name = nameAt(found[1]!);
    if (!name) continue;
    if (found.index > end) spans.push({ text: text.slice(end, found.index) });
    spans.push({ text: found[0], name });
    end = found.index + found[0].length;
  }
  if (end < text.length || !spans.length) spans.push({ text: text.slice(end) });
  return spans;
}
