import type { ProjectId, ThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { OrchestrationThreadSearchMatch } from "@t3tools/contracts/threadSearch";
import { applyThreadToolOverrides } from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import type { BotExperienceResult } from "../orchestration-v2/BotExperienceStore.ts";
import { isBotOwnerInput } from "../orchestration-v2/BotGrowthConversation.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { readObeliskRecall } from "./ObeliskRecall.ts";

type Search = {
  readonly homeThreadId: ThreadId;
  readonly runId: RunId;
  readonly botId: string;
  readonly query: string;
  readonly projectId?: ProjectId | undefined;
  readonly limit?: number | undefined;
};
type Match = OrchestrationThreadSearchMatch & { readonly title: string };
export const denyHistory = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Bot history requires a direct owner request in the Bot's private Home.",
  });

// Recheck ownership after the CLI returns. A thread may have been closed, shared,
// rolled back, or moved to a different native session while Obelisk was reading it.
const snapshot = Effect.fn("BotHistory.snapshot")(function* (input: Search) {
  const store = yield* ProjectionStoreV2;
  const folders = yield* ManagedProjectFolders;
  const settings = yield* (yield* ServerSettingsService).getSettings;
  if (!settings.botProfiles?.some((profile) => profile.id === input.botId))
    return yield* denyHistory();
  const { thread, runs, messages } = yield* store.getThreadRecords(
    input.homeThreadId,
    ["runs", "messages"],
    { runIds: [input.runId], messageRunIds: [input.runId], messageRoles: ["user"] },
  );
  const run = runs.find((r) => r.id === input.runId);
  const owner = messages.find((m) => m.id === run?.userMessageId);
  if (
    run?.status !== "running" ||
    run.threadId !== input.homeThreadId ||
    !owner ||
    owner.runId !== run.id ||
    owner.threadId !== input.homeThreadId ||
    !isBotOwnerInput(owner, input.botId) ||
    !(yield* folders.isScratchProject(thread.projectId))
  )
    return yield* denyHistory();
  const data = yield* store.readBotExperiences({
    homeThreadId: input.homeThreadId,
    botId: input.botId,
    query: input.query,
    projectId: input.projectId,
  });
  if (!data.allowed) return yield* denyHistory();
  const tools = applyThreadToolOverrides(
    resolveProjectSettings(settings, thread.projectId).settings,
    thread.toolOverrides,
  );
  return tools.disabledSkills.includes("obelisk") ? { ...data, sources: [] } : data;
});

function snippet(text: string, needle: string) {
  const start = Math.max(0, text.toLowerCase().indexOf(needle) - 60);
  return text.slice(start, start + 240).toWellFormed();
}

export function historyMatches(
  input: Search,
  current: BotExperienceResult,
  prior: BotExperienceResult["sources"],
  hits: readonly { threadId: ThreadId; text: string; timestamp: string }[],
) {
  if (!current.allowed) return [];
  const needle = input.query.trim().toLowerCase();
  const matches: Match[] = [];
  for (const entry of current.entries) {
    if (input.projectId && entry.projectId !== input.projectId) continue;
    const assistant = entry.answer.toLowerCase().includes(needle);
    const body = assistant ? entry.answer : entry.question;
    if (!body.toLowerCase().includes(needle)) continue;
    matches.push({
      threadId: entry.threadId,
      projectId: entry.projectId,
      title: entry.title,
      source: assistant ? "assistant" : "user",
      snippet: snippet(body, needle),
      messageCreatedAt: entry.updatedAt,
    });
  }
  for (const hit of hits) {
    const source = current.sources.find((s) => s.threadId === hit.threadId);
    if (
      !source ||
      (input.projectId && input.projectId !== source.projectId) ||
      !prior.some(
        (s) =>
          s.threadId === source.threadId &&
          s.nativeId === source.nativeId &&
          s.projectId === source.projectId,
      ) ||
      !hit.text.toLowerCase().includes(needle) ||
      matches.some((m) => m.threadId === hit.threadId)
    )
      continue;
    matches.push({
      threadId: source.threadId,
      projectId: source.projectId,
      title: source.title,
      source: "assistant",
      snippet: snippet(hit.text, needle),
      messageCreatedAt: hit.timestamp,
    });
  }
  return matches.slice(0, Math.min(10, input.limit ?? 10));
}

export const searchBotHistory = Effect.fn("BotHistory.search")(
  function* (input: Search) {
    if (input.query.trim().length < 2 || input.query.length > 200) return yield* denyHistory();
    const initial = yield* snapshot(input);
    const known = historyMatches(input, initial, [], []);
    if (known.length >= Math.min(10, input.limit ?? 10)) return known;
    const refs = initial.sources.filter(
      (s) =>
        (!input.projectId || s.projectId === input.projectId) &&
        !known.some((m) => m.threadId === s.threadId),
    );
    if (!refs.length) return known;
    const hits = yield* readObeliskRecall(refs, input.query);
    return historyMatches(input, yield* snapshot(input), refs, hits);
  },
  Effect.mapError(() => denyHistory()),
);
