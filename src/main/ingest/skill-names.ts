// Claude Code calls a namespaced skill `<namespace>:<name>` (a plugin, claude.ai's
// `anthropic-skills`, a sibling repo's directory), but its attributionSkill records carry the bare
// `<name>` (docs/transcript-ingest.md). Comparing the two needs the bare form.
export function bareSkillName(name: string): string {
  return name.slice(name.lastIndexOf(':') + 1)
}

// Bare name → the name each skill was last called by, in transcript order.
export function calledSkillNames(names: Iterable<string>): Map<string, string> {
  const called = new Map<string, string>()
  for (const name of names) called.set(bareSkillName(name), name)
  return called
}
