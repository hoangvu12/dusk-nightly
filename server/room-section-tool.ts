/** manage_room move_section: an existing sidebar section by name (any case), or General for none. */
export function roomSectionFromTool(value: string | undefined, sections: readonly string[]): { section: string | undefined } | { error: string } {
  const wanted = value?.trim();
  if (wanted === undefined) return { error: "move_section requires section: the name of an existing sidebar section from list_team_setup, or General" };
  if (!wanted || wanted.toLowerCase() === "general") return { section: undefined };
  const found = sections.find((name) => name === wanted) ?? sections.find((name) => name.toLowerCase() === wanted.toLowerCase());
  return found ? { section: found } : { error: `there is no sidebar section named "${wanted.slice(0, 60)}": use one from list_team_setup, or General; a new section is made with propose_team_setup` };
}
