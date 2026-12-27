import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import {
  botActivityRequest,
  botActivitySignal,
  botChats,
  isBotActivityHome,
  recentBotActivity,
} from "./botChats.ts";
import {
  type EnvironmentThreadShell,
  type ThreadRunSummary,
  presentThreadShell,
} from "./state/models.ts";
import { v2Now, v2ThreadShell } from "./state/orchestrationV2TestFixtures.ts";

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
  it("only requests activity for a local, owner-created Home on its own host", () => {
    const environmentId = EnvironmentId.make("mini");
    const home = presentThreadShell(environmentId, {
      ...v2ThreadShell,
      bot: { id: "review", kind: "home" },
    });
    expect(isBotActivityHome(home)).toBe(true);
    expect(botActivityRequest({ environmentId, threadId: home.id })).toEqual({
      environmentId,
      input: { query: "bot:recent", botHomeThreadId: home.id, titlesOnly: true },
    });
    expect(isBotActivityHome({ ...home, archivedAt: now })).toBe(false);
    expect(isBotActivityHome({ ...home, deletedAt: now })).toBe(false);
    expect(isBotActivityHome({ ...home, bot: { id: "review", kind: "chat" } })).toBe(false);
    expect(isBotActivityHome({ ...home, source: { ...home.source, createdBy: "agent" } })).toBe(
      false,
    );
    expect(isBotActivityHome({ ...home, lineage: { ...home.lineage, sideChat: true } })).toBe(
      false,
    );
    expect(isBotActivityHome({ ...home, id: ThreadId.make("thread:import:moved") })).toBe(false);
  });

  it("refreshes for finished and removed mentions, ignoring settlement and unrelated activity", () => {
    const home = { ...v2ThreadShell, bot: { id: "review", kind: "home" as const } };
    const task = {
      ...v2ThreadShell,
      id: ThreadId.make("mention"),
      bot: { id: "review", kind: "task" as const },
      status: "completed" as const,
      lineage: {
        rootThreadId: ThreadId.make("origin"),
        parentThreadId: ThreadId.make("origin"),
        relationshipToParent: "subagent" as const,
      },
    };
    const signal = botActivitySignal([home, task], home.id);
    const origin = { ...v2ThreadShell, id: task.lineage.parentThreadId };
    expect(botActivitySignal([home, task, origin], home.id)).not.toBe(signal);
    expect(botActivitySignal([home, task, { ...origin, archivedAt: v2Now }], home.id)).toBe(signal);
    expect(botActivitySignal([home], home.id)).not.toBe(signal);
    expect(botActivitySignal([home, { ...task, status: "running" }], home.id)).not.toBe(signal);
    expect(botActivitySignal([home, { ...task, archivedAt: v2Now }], home.id)).not.toBe(signal);
    expect(
      botActivitySignal(
        [
          home,
          { ...task, settledOverride: "settled", settledAt: v2Now },
          { ...task, id: ThreadId.make("other"), bot: { id: "other", kind: "task" } },
        ],
        home.id,
      ),
    ).toBe(signal);
  });

  it("ignores ordinary search hits and expires rows on an open Home without a new request", () => {
    const home = ThreadId.make("home");
    const rows = Array.from({ length: 12 }, (_, index) => ({
      threadId: ThreadId.make(`mention-${index}`),
      projectId: v2ThreadShell.projectId,
      kind: "task" as const,
      title: "Review",
      question: "Check the landing page",
      answer: "Reviewed",
      status: "completed",
      updatedAt: now,
    }));
    const matches = [
      {
        threadId: ThreadId.make("foreign"),
        projectId: v2ThreadShell.projectId,
        source: "assistant" as const,
        snippet: "unrelated result",
        messageCreatedAt: null,
      },
    ];
    const response = AsyncResult.success({
      matches,
      botRecent: [{ ...rows[0]!, threadId: home }, ...rows],
    });
    expect(recentBotActivity(AsyncResult.success({ matches }), home, Date.parse(now))).toEqual([]);
    expect(recentBotActivity(response, home, Date.parse(now))).toEqual(rows.slice(0, 10));
    expect(recentBotActivity(response, home, Date.parse("2026-12-20T08:01:00Z"))).toEqual([]);
  });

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
