import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isMovedThreadId,
  type OrchestrationV2SearchThreadsResult,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type * as AsyncResult from "effect/reactivity/AsyncResult";

import type { EnvironmentThreadShell } from "./state/models.ts";
import { isThreadWorking } from "./state/threadInbox.ts";
import { resolveThreadRequest } from "./state/threadStatus.ts";

// Orca's Items grouping, derived from the same state used by the T3 inbox.
// A completed turn can still need review. Only an explicit close or cancellation closes it.
function itemGroup(thread: EnvironmentThreadShell) {
  if (
    resolveThreadRequest(thread) ||
    thread.hasActionableProposedPlan ||
    thread.pendingBackgroundTasks.some((task) => task.needsUserAction)
  )
    return "needsYou";
  if (thread.settledOverride === "settled") return "closed";
  const status = thread.latestRun?.status;
  if (isThreadWorking(thread) || (thread.runningSubagentCount ?? 0) > 0) return "inProgress";
  if (thread.runtime?.status === "failed" || status === "failed" || status === "interrupted")
    return "blocked";
  if (status === "cancelled" || status === "rolled_back") return "closed";
  return "recent";
}

/** Pass the selected host's shell rows, including subagents. Bot IDs are local to a host. */
export function botChats(threads: readonly EnvironmentThreadShell[], botId: string) {
  const rows = threads
    .filter((thread) => thread.bot?.id === botId && !thread.archivedAt && !thread.deletedAt)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const items: Record<ReturnType<typeof itemGroup>, EnvironmentThreadShell[]> = {
    needsYou: [],
    blocked: [],
    inProgress: [],
    recent: [],
    closed: [],
  };
  let home: EnvironmentThreadShell | null = null;
  const chats: EnvironmentThreadShell[] = [];
  for (const row of rows) {
    const group = itemGroup(row);
    if (row.bot?.kind === "home") {
      if (home) continue;
      home = row;
      if (group === "recent" || group === "closed") continue;
    } else if (row.bot?.kind === "chat") {
      chats.push(row);
    }
    items[group].push(row);
  }
  return { home, chats, items };
}

/** Only a locally owned, persisted Home may ask the host for its other conversations. */
export function isBotActivityHome(thread: EnvironmentThreadShell) {
  return (
    thread.bot?.kind === "home" &&
    thread.source.createdBy === "user" &&
    (thread.source.creationSource === "web" || thread.source.creationSource === "mobile") &&
    !thread.archivedAt &&
    !thread.deletedAt &&
    !thread.linkOrigin &&
    !thread.delegatedFrom &&
    !thread.handoff &&
    !thread.workflowRun &&
    !thread.forkedFrom &&
    !thread.source.historyOrigin &&
    !isMovedThreadId(thread.id) &&
    !thread.lineage.parentThreadId &&
    !thread.lineage.relationshipToParent &&
    !thread.lineage.sideChat &&
    !thread.lineage.workflowStep &&
    thread.lineage.rootThreadId === thread.id
  );
}

// The shell is only an invalidation signal. It lacks the owner's guest and sharing context,
// so never use a title or last-message fragment from it as a fallback for older servers.
export function botActivitySignal(
  threads: readonly OrchestrationV2ThreadShell[],
  homeId: ThreadId,
) {
  const home = threads.find((thread) => thread.id === homeId)?.bot;
  if (home?.kind !== "home") return "";
  const activities = [];
  const parents = new Set<ThreadId>();
  for (const thread of threads) {
    if (
      thread.bot?.id !== home.id ||
      thread.bot.kind === "home" ||
      thread.deletedAt ||
      thread.archivedAt ||
      thread.linkOrigin ||
      thread.delegatedFrom ||
      thread.handoff
    )
      continue;
    if (thread.bot.kind === "task" && thread.lineage.parentThreadId) {
      parents.add(thread.lineage.parentThreadId);
    }
    // Keep a running task's ID: settling can drop it straight out of the shell, which
    // must refresh Home too. Ignore streaming deltas, opens, pins and settlement alone.
    activities.push(
      thread.status === "completed" || thread.status === "idle"
        ? [
            thread.id,
            thread.projectId,
            thread.latestRunId,
            thread.title,
            thread.pendingGuestMessageCount,
          ]
        : [thread.id],
    );
  }
  // Archiving a mention's originating conversation can revoke the task's eligibility
  // without changing the task itself. Other turns in that conversation do not matter.
  if (parents.size) {
    for (const parent of threads) {
      if (parents.has(parent.id) && !parent.deletedAt && !parent.archivedAt) {
        activities.push([
          parent.id,
          parent.projectId,
          Boolean(parent.linkOrigin || parent.handoff),
          parent.pendingGuestMessageCount,
        ]);
      }
    }
  }
  return JSON.stringify(activities);
}

export function botActivityRequest(home: ScopedThreadRef) {
  return {
    environmentId: home.environmentId,
    // Older hosts can ignore the extra field and treat this as ordinary search. Skip their
    // full-text scan and ignore all generic matches, even if they happen to match the Bot.
    input: { query: "bot:recent", botHomeThreadId: home.threadId, titlesOnly: true },
  };
}

/** Re-check the time window on the client without polling when Home is left open. */
export function recentBotActivity(
  response: AsyncResult.AsyncResult<OrchestrationV2SearchThreadsResult, unknown>,
  homeId: ThreadId,
  nowMs: number,
) {
  if (response._tag !== "Success" || response.waiting) return [];
  const cutoff = nowMs - 48 * 60 * 60 * 1000;
  return (response.value.botRecent ?? [])
    .filter(
      (row) =>
        row.threadId !== homeId &&
        row.status === "completed" &&
        Date.parse(row.updatedAt) >= cutoff,
    )
    .slice(0, 10);
}
