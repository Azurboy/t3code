import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { botChats } from "./botChats.ts";
import type { EnvironmentThreadShell, ThreadRunSummary } from "./state/models.ts";

const now = "2026-12-18T08:00:00.000Z";

function thread(
  id: string,
  kind: "home" | "chat" | "task",
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    id: ThreadId.make(id),
    bot: { id: "review", kind },
    updatedAt: now,
    pendingBackgroundTasks: [],
    archivedAt: null,
    deletedAt: null,
    latestRun: null,
    runtime: null,
    ...overrides,
  } as EnvironmentThreadShell;
}

function run(status: ThreadRunSummary["status"]): ThreadRunSummary {
  return {
    runId: RunId.make("run"),
    status,
    requestedAt: now,
    startedAt: now,
    completedAt: now,
    assistantMessageId: null,
  };
}

describe("botChats", () => {
  it("keeps one Home and sorts chats, excluding deleted, archived and unrelated threads", () => {
    const home = thread("home", "home");
    const older = thread("old", "chat", { updatedAt: "2026-12-12T08:00:00.000Z" });
    const newer = thread("new", "chat");
    const task = thread("task", "task");
    const rows = [
      older,
      task,
      home,
      newer,
      thread("former", "home", { archivedAt: now }),
      thread("gone", "task", { deletedAt: now }),
      thread("other", "chat", { bot: { id: "other", kind: "chat" } }),
      thread("ordinary", "chat", { bot: undefined }),
    ];
    const result = botChats(rows, "review");
    expect(result.home).toBe(home);
    expect(result.chats).toEqual([newer, older]);
    expect(result.items.recent).toEqual([newer, task, older]);
    expect(rows[0]).toBe(older);
    expect(botChats(rows, "absent").home).toBeNull();
  });

  it("surfaces actions first and separates blocked, still running, returned and closed work", () => {
    const approval = thread("approval", "home", { pendingSubagentRequest: "approval" });
    const plan = thread("plan", "chat", { hasActionableProposedPlan: true });
    // A historical settlement time alone does not close a reopened thread.
    const broken = thread("failed", "task", {
      latestRun: run("failed"),
      settledAt: now,
      settledOverride: null,
    });
    const stopped = thread("interrupted", "task", { latestRun: run("interrupted") });
    const active = thread("busy", "task", { runningSubagentCount: 1 });
    const returned = thread("completed", "task", { latestRun: run("completed") });
    const cancelled = thread("cancelled", "task", { latestRun: run("cancelled") });
    const closed = thread("settled", "chat", { settledOverride: "settled" });
    expect(
      botChats([closed, plan, broken, approval, returned, active, stopped, cancelled], "review")
        .items,
    ).toEqual({
      needsYou: [approval, plan],
      blocked: [broken, stopped],
      inProgress: [active],
      recent: [returned],
      closed: [cancelled, closed],
    });
  });
});
