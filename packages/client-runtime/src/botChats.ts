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
