export const PLAIN_PLACEHOLDER_REFUSAL =
  "Not run: this command holds a ⟦dusk:…⟧ placeholder but does not go through dusk-secret, so the program would get the placeholder text instead of the secret. Run it again as dusk-secret <command>.";

export function plainPlaceholder(command: unknown): boolean {
  return typeof command === "string" && command.includes("⟦dusk:") && !/(^|[\s;&|(])dusk-secret(\.cmd)?(\s|$)/.test(command);
}
