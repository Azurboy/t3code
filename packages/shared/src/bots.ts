import type { BotProfile } from "@t3tools/contracts/bots";
import { botMemoryLineKind } from "./orca/botMemory.ts";
import { isStarterSoul } from "./orca/botSoul.ts";

// Agent/session mode belongs to the new thread's permissions, never to its Bot.
export function botModelOptionAllowed(descriptor: {
  readonly id: string;
  readonly role?: string | undefined;
}): boolean {
  return (
    descriptor.role !== "mode" && descriptor.id !== "_t3/session-mode" && descriptor.id !== "agent"
  );
}

function memoryForProject(memory: string, projectId?: string) {
  const lines = new Set<string>();
  for (const raw of memory.split(/\r\n?|\n|\u2028|\u2029/)) {
    const line = raw
      .trim()
      .replace(/^[-*]\s+/, "")
      .replace(/^\d{4}-\d{2}-\d{2}\s*[:：–—-]?\s+/, "");
    if (line.length === 0 || line.startsWith("#")) continue;
    const { scope } = botMemoryLineKind(line);
    // Never make an unfinished project-scoped line global.
    if (scope ? scope !== projectId : /^(?:rule|prefers|decided|lesson|fact)\s*[(（]/i.test(line))
      continue;
    lines.add(line);
  }
  return Array.from(lines).join("\n");
}

export function botTaskPrompt(
  bot: BotProfile,
  task: string,
  projectId?: string,
  disabledSkills: readonly string[] = [],
): string {
  const memory = memoryForProject(bot.memory, projectId);
  const skills = bot.skills.filter((name) => !disabledSkills.includes(name));
  return [
    `Bot: ${bot.name} (revision ${bot.revision})`,
    isStarterSoul(bot.prompt) ? "" : bot.prompt.trim(),
    skills.length > 0
      ? `Use these skills only when relevant and available in this workspace: ${skills.join(", ")}. If a required skill is unavailable, report that limitation.`
      : "",
    memory ? `Saved guidance for this task:\n${memory}` : "",
    `Task:\n${task}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
