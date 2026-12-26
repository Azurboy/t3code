import { graphemePrefix } from "@t3tools/shared/graphemes";

// Thread and scheduled-task lists render titles on one line.
export const firstLineTitle = (title: string | undefined): string | undefined =>
  title
    ?.split(/[\r\n\u2028\u2029]/)
    .find((line) => line.trim().length > 0)
    ?.trim();

export function botTaskTitle(name: string, task: string): string {
  const prefix = `@${name} · `;
  const detail = firstLineTitle(task) ?? "Review the attached material.";
  const excerpt = graphemePrefix(detail, Math.min(48, 71 - prefix.length));
  return prefix + (excerpt.length === detail.length ? detail : `${excerpt.trimEnd()}…`);
}
