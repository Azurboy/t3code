// Adapted from stablyai/orca at e87029ecaf77 (MIT, see LICENSE).
// What a MEMORY.md line says it is, by its first word after the date ("Rule:", "Prefers:", …), and
// whether an untyped line still reads like a standing instruction from the owner.

const BOT_MEMORY_KINDS = ["rule", "preference", "decision", "lesson", "fact"] as const;
export type BotMemoryKind = (typeof BOT_MEMORY_KINDS)[number];

const BOT_MEMORY_KIND_WORDS: Record<BotMemoryKind, string> = {
  rule: "Rule",
  preference: "Prefers",
  decision: "Decided",
  lesson: "Lesson",
  fact: "Fact",
};

const KIND_OF_WORD = new Map<string, BotMemoryKind>(
  BOT_MEMORY_KINDS.map((kind) => [BOT_MEMORY_KIND_WORDS[kind].toLowerCase(), kind]),
);

const KIND_PREFIX =
  /^(rule|prefers|decided|lesson|fact)(?:\s*[(\uFF08]([^()\uFF08\uFF09]{1,256})[)\uFF09])?\s*[:\uFF1A]\s*/i;

/** A fact's kind and project scope from its leading word; null kind: an untyped (legacy) line. */
export function botMemoryLineKind(text: string): {
  kind: BotMemoryKind | null;
  scope: string | null;
} {
  const typed = KIND_PREFIX.exec(text.trim());
  return typed
    ? { kind: KIND_OF_WORD.get(typed[1]!.toLowerCase()) ?? null, scope: typed[2]?.trim() || null }
    : { kind: null, scope: null };
}
