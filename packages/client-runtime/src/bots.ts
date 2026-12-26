import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { BOT_LIMITS, type BotProfile } from "@t3tools/contracts/bots";
import { indexText, matchIndexed, parseBotSearchQuery } from "@t3tools/shared/orca/botSearch";
import { soulDescription } from "@t3tools/shared/orca/botSoul";
import { isHostPath, normalizeProjectPathForDispatch } from "@t3tools/shared/path";

import type { EnvironmentProject } from "./state/models.ts";
import { findProjectByPath, isScratchProject } from "./state/projects.ts";

export { BOT_LIMITS };
export const DEFAULT_BOT_AVATAR = "🤖";

export function availableBotWorkspaces(
  projects: readonly EnvironmentProject[],
  environmentId: EnvironmentId,
  scratchRoot: string | null | undefined,
) {
  return projects
    .filter(
      (project) =>
        project.environmentId === environmentId &&
        project.archivedAt == null &&
        !isScratchProject(project, scratchRoot),
    )
    .sort(
      (left, right) =>
        left.title.localeCompare(right.title) ||
        left.workspaceRoot.localeCompare(right.workspaceRoot),
    );
}

/** Search display names and paths together. Folding is for search only, never for directory identity. */
export function matchBotWorkspaces(projects: readonly EnvironmentProject[], query: string) {
  const parsed = parseBotSearchQuery(query);
  if (!parsed) return projects;
  return projects.filter((project) =>
    matchIndexed(indexText(project.title + "\n" + project.workspaceRoot), parsed),
  );
}

/** Resolve the destination *before* creating a new project chat. The draft then owns its project.
 * A removed default must never turn the currently open repository into an implicit fallback. */
export function resolveBotWorkspace<
  Project extends {
    readonly id: ProjectId;
    readonly environmentId: EnvironmentId;
    readonly archivedAt?: string | null | undefined;
    readonly isScratch?: boolean | undefined;
  },
>(input: {
  readonly environmentId: EnvironmentId;
  readonly projects: readonly Project[];
  readonly defaultProjectId?: ProjectId | null | undefined;
  readonly currentProjectId?: ProjectId | null | undefined;
}) {
  const id = input.defaultProjectId ?? input.currentProjectId;
  const project =
    input.projects.find(
      (entry) =>
        entry.environmentId === input.environmentId &&
        entry.id === id &&
        entry.archivedAt == null &&
        (input.defaultProjectId == null || !entry.isScratch),
    ) ?? null;
  return { project, missing: project === null && input.defaultProjectId != null };
}

/** A path is only used to find or register a project on the chosen computer. */
export function resolveBotFolderPath(input: {
  readonly environmentId: EnvironmentId;
  readonly projects: readonly EnvironmentProject[];
  readonly path: string;
  readonly scratchRoot?: string | null | undefined;
}) {
  const workspaceRoot = normalizeProjectPathForDispatch(input.path);
  // A pasted path must never resolve to a sibling if the final folder name ends in a space.
  if (
    input.path !== input.path.trimEnd() ||
    workspaceRoot !== workspaceRoot.trimEnd() ||
    !isHostPath(workspaceRoot) ||
    isScratchProject({ workspaceRoot }, input.scratchRoot)
  ) {
    return { kind: "unavailable" } as const;
  }
  const project = findProjectByPath(
    input.projects.filter((entry) => entry.environmentId === input.environmentId),
    workspaceRoot,
  );
  if (!project) return { kind: "add", workspaceRoot } as const;
  if (project.archivedAt || project.isScratch) return { kind: "unavailable" } as const;
  return { kind: "existing", projectId: project.id } as const;
}

export interface BotDraft {
  defaultProjectId: ProjectId | null;
  name: string;
  avatar: string;
  prompt: string;
  skills: string;
  memory: string;
}

export function botDraft(bot?: BotProfile): BotDraft {
  return {
    defaultProjectId: bot?.defaultProjectId ?? null,
    name: bot?.name ?? "",
    avatar: bot?.avatar ?? DEFAULT_BOT_AVATAR,
    prompt: bot?.prompt ?? "",
    skills: bot?.skills.join(", ") ?? "",
    memory: bot?.memory ?? "",
  };
}

export function botTemplates(locale: string): readonly BotDraft[] {
  const zh = locale.toLowerCase().startsWith("zh");
  return [
    {
      ...botDraft(),
      avatar: "🔬",
      name: zh ? "科研负责人" : "Research lead",
      prompt: zh
        ? "明确研究问题，核对当前证据和已否决的路线。给出最值得验证的假设、下一步实验和停止条件。"
        : "Identify the research question, evidence and discarded approaches. Propose the most useful hypothesis, next experiment and stopping criteria.",
    },
    {
      ...botDraft(),
      avatar: "🛠️",
      name: zh ? "工程负责人" : "Engineering lead",
      prompt: zh
        ? "围绕交付目标核对需求、版本和验收条件。改动后说明验证结果和未覆盖的风险，区分本地验证与正式上线。"
        : "Check requirements, version and acceptance criteria. Report test results, remaining risks and which changes have actually shipped.",
    },
    {
      ...botDraft(),
      avatar: "🔎",
      name: zh ? "独立审查" : "Independent reviewer",
      prompt: zh
        ? "独立审查指定的证据和版本，优先找反例。只读检查，给出结论、证据位置和缺口。缺少必要证据时说明无法验收。"
        : "Independently review the specified evidence and version. Look for counterexamples. Work read-only. Report findings, evidence locations and gaps. Withhold acceptance when required evidence is missing.",
    },
  ];
}

function skillNames(skills: string) {
  return [
    ...new Set(
      skills
        .split(/[,，\r\n]/)
        .map((name) => name.trim().replace(/^\$/, ""))
        .filter(Boolean),
    ),
  ];
}

export function botMemoryPrefix(projectId: string) {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Orca MEMORY.md syntax, parsed on the host.
  return `Rule(${projectId}): `;
}

export function botDraftError(
  profiles: readonly BotProfile[],
  draft: BotDraft,
  existing?: BotProfile,
): "name" | "duplicate" | "limit" | "conflict" | null {
  const name = draft.name.trim();
  if (!name || /[\r\n]/.test(name)) return "name";
  if (
    existing &&
    !profiles.some((bot) => bot.id === existing.id && bot.revision === existing.revision)
  )
    return "conflict";
  if (
    profiles.some(
      (bot) =>
        bot.id !== existing?.id &&
        bot.name.normalize("NFKC").toLowerCase() === name.normalize("NFKC").toLowerCase(),
    )
  )
    return "duplicate";
  const skills = skillNames(draft.skills);
  return (!existing && profiles.length >= BOT_LIMITS.profiles) ||
    name.length > BOT_LIMITS.name ||
    draft.avatar.trim().length > BOT_LIMITS.avatar ||
    draft.prompt.trim().length > BOT_LIMITS.prompt ||
    draft.memory.trim().length > BOT_LIMITS.memory ||
    skills.length > BOT_LIMITS.skills ||
    skills.some((name) => name.length > BOT_LIMITS.skill)
    ? "limit"
    : null;
}

function newBotId() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function saveBot(
  profiles: readonly BotProfile[],
  draft: BotDraft,
  existing?: BotProfile,
  createId = newBotId,
): readonly BotProfile[] {
  const error = botDraftError(profiles, draft, existing);
  if (error) throw new Error(error);
  const bot: BotProfile = {
    id: existing?.id ?? createId(),
    revision: (existing?.revision ?? 0) + 1,
    ...(draft.defaultProjectId == null ? {} : { defaultProjectId: draft.defaultProjectId }),
    name: draft.name.trim(),
    avatar: draft.avatar.trim() || DEFAULT_BOT_AVATAR,
    prompt: draft.prompt.trim(),
    memory: draft.memory.trim(),
    skills: skillNames(draft.skills),
  };
  return existing ? profiles.map((item) => (item.id === bot.id ? bot : item)) : [...profiles, bot];
}

export function botProfilesPatch(profiles: readonly BotProfile[], next: readonly BotProfile[]) {
  return {
    botProfiles: next,
    botProfilesBase: profiles.map(({ id, revision }) => ({ botId: id, botRevision: revision })),
  };
}

export function removeBot(profiles: readonly BotProfile[], bot: BotProfile): readonly BotProfile[] {
  if (!profiles.some((item) => item.id === bot.id && item.revision === bot.revision))
    throw new Error("conflict");
  return profiles.filter((item) => item.id !== bot.id);
}

const searchCache = new WeakMap<
  BotProfile,
  { name: ReturnType<typeof indexText>; purpose: ReturnType<typeof indexText> }
>();

export function matchBotProfiles(
  profiles: readonly BotProfile[],
  query: string,
): readonly BotProfile[] {
  const parsed = parseBotSearchQuery(query.trim().replace(/^@/, ""));
  if (!parsed) return profiles;
  const byName: BotProfile[] = [];
  const byPurpose: BotProfile[] = [];
  for (const bot of profiles) {
    let index = searchCache.get(bot);
    if (!index) {
      index = { name: indexText(bot.name), purpose: indexText(soulDescription(bot.prompt) ?? "") };
      searchCache.set(bot, index);
    }
    if (matchIndexed(index.name, parsed)) byName.push(bot);
    else if (matchIndexed(index.purpose, parsed)) byPurpose.push(bot);
  }
  return [...byName, ...byPurpose];
}
