import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isLiveSubagentShell,
  isMovedThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { isAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { isSlashCommandMessage } from "./ContextHandoffDelivery.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

interface HomeMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

export interface HomeConversation {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly lastActivityAt: string;
  readonly messages: ReadonlyArray<HomeMessage>;
}

const MAX_LINES = 400;
const MAX_LINE_CHARS = 500;
const MAX_CHARS = 24_000;

function isIdleHome(shell: OrchestrationV2ThreadShell, botId: string): boolean {
  return (
    shell.bot?.kind === "home" &&
    shell.bot.id === botId &&
    shell.createdBy === "user" &&
    shell.archivedAt === null &&
    shell.deletedAt === null &&
    shell.lineage.rootThreadId === shell.id &&
    shell.lineage.parentThreadId === null &&
    shell.lineage.relationshipToParent === null &&
    !shell.lineage.sideChat &&
    !shell.lineage.workflowStep &&
    !shell.forkedFrom &&
    !shell.historyOrigin &&
    !shell.workflowRun &&
    !shell.linkOrigin &&
    !shell.delegatedFrom &&
    !shell.handoff &&
    !isMovedThreadId(shell.id) &&
    shell.activeRunId === null &&
    !shell.handoffBlocked &&
    !shell.runningSubagentCount &&
    !isLiveSubagentShell(shell) &&
    shell.modelSelection.instanceId === shell.providerInstanceId
  );
}

// An @mention delegates just this turn, even when the recipient is the Home Bot itself.
export function isBotOwnerInput(
  message: OrchestrationV2ConversationMessage,
  botId: string,
): boolean {
  const context = message.context;
  return (
    message.role === "user" &&
    message.createdBy === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    !message.scheduledTaskId &&
    !message.notification &&
    !message.senderThreadId &&
    !message.linkedSender &&
    !message.idleCompaction &&
    !message.workflowScript &&
    !message.delegatedCompletion &&
    !message.askingProviderThreadId &&
    !context?.guest &&
    ((context?.botId === undefined && context?.botChat === undefined) ||
      (context?.botId === botId && context.botChat === "home")) &&
    !isSlashCommandMessage(message) &&
    !isAttachmentOnlyBootstrapPrompt(message.text)
  );
}

type MessageItem = Extract<OrchestrationV2TurnItem, { type: "user_message" | "assistant_message" }>;

function plainMessage(
  item: MessageItem,
  message: OrchestrationV2ConversationMessage | undefined,
  run: OrchestrationV2Run,
  botId: string,
  cutoff: number,
): HomeMessage | null {
  if (
    !message ||
    message.threadId !== run.threadId ||
    message.runId !== run.id ||
    message.streaming ||
    message.attachments.length ||
    message.context?.records.length ||
    item.status !== "completed" ||
    item.attachments?.length ||
    item.textOmitted ||
    message.text !== item.text ||
    !message.text.trim() ||
    DateTime.toEpochMillis(message.createdAt) <= cutoff ||
    /<t3_context\b|t3-context:\/\//iu.test(message.text)
  )
    return null;
  if (item.type === "user_message") {
    if (!isBotOwnerInput(message, botId)) return null;
  } else if (
    item.streaming ||
    (item.phase !== undefined && item.phase !== "final_answer") ||
    item.providerThreadId !== run.providerThreadId ||
    message.role !== "assistant" ||
    message.createdBy !== "agent" ||
    message.creationSource !== "provider"
  )
    return null;
  return {
    role: item.type === "user_message" ? "user" : "assistant",
    text: message.text,
    createdAt: DateTime.formatIso(message.createdAt),
  };
}

function recentText(input: ReadonlyArray<HomeMessage>): HomeMessage[] {
  const messages: HomeMessage[] = [];
  let linesLeft = MAX_LINES;
  let charsLeft = MAX_CHARS;
  for (const message of input
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
    .reverse()) {
    const lines: string[] = [];
    for (const line of message.text.split(/\r\n?|\n|\u2028|\u2029/u).reverse()) {
      if (!linesLeft || charsLeft <= 0) break;
      const text = line
        .trim()
        .slice(0, Math.min(MAX_LINE_CHARS, charsLeft))
        .replace(/\p{Surrogate}$/u, "");
      if (!text) continue;
      lines.push(text);
      linesLeft--;
      charsLeft -= text.length + 1;
    }
    if (lines.length) messages.push({ ...message, text: lines.reverse().join("\n") });
    if (!linesLeft || charsLeft <= 0) break;
  }
  return messages.reverse();
}

export const readBotGrowthConversation = Effect.fn("BotGrowthConversation.read")(
  function* (botId: string, since: string) {
    const cutoff = Date.parse(since);
    if (!Number.isFinite(cutoff)) return null;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = yield* store.findBotHome(botId);
    if (!threadId) return null;
    const shell = yield* store.getThreadShell(threadId);
    if (
      !shell ||
      !isIdleHome(shell, botId) ||
      !shell.latestUserAuthoredMessageAt ||
      DateTime.toEpochMillis(shell.latestUserAuthoredMessageAt) <= cutoff
    )
      return null;

    // Visible rows exclude rollbacks. Read just the newest page, never a thread dump or a handoff.
    const page = yield* store.getTimelinePage(threadId, {
      view: "messages",
      beforePosition: Number.POSITIVE_INFINITY,
      limit: MAX_LINES,
    });
    const items = page.items.flatMap(({ visibility, sourceThreadId, item }) =>
      visibility === "local" &&
      sourceThreadId === threadId &&
      item.threadId === threadId &&
      DateTime.toEpochMillis(item.updatedAt) > cutoff &&
      item.parentItemId === null &&
      (item.type === "user_message" || item.type === "assistant_message")
        ? [item]
        : [],
    );
    if (!items.length) return null;
    const byRun = Map.groupBy(items, (item) => item.runId);
    const { thread, runs, messages } = yield* store.getThreadRecords(
      threadId,
      ["runs", "messages"],
      {
        runIds: [...byRun.keys()].filter((id) => id !== null),
        messageIds: items.map((item) => item.messageId),
      },
    );
    // Never combine a page with an archived, moved or concurrently changed Home.
    if (
      thread.archivedAt ||
      thread.deletedAt ||
      thread.bot?.kind !== "home" ||
      thread.bot.id !== botId ||
      thread.projectId !== shell.projectId ||
      DateTime.toEpochMillis(thread.updatedAt) !== DateTime.toEpochMillis(shell.updatedAt)
    )
      return null;

    const byId = new Map(messages.map((message) => [message.id, message]));
    const input: HomeMessage[] = [];
    for (const run of runs) {
      if (
        run.status !== "completed" ||
        run.threadId !== threadId ||
        run.providerInstanceId !== shell.providerInstanceId ||
        run.modelSelection.instanceId !== shell.providerInstanceId ||
        run.delegatedTaskId ||
        run.delegatedCompletion ||
        run.sourcePlanRef ||
        run.restartContinuationOfRunId ||
        run.manualContinuationOfRunId ||
        run.usageLimitContinuationOfRunId
      )
        continue;
      const rows = byRun.get(run.id) ?? [];
      const users = rows.filter((item) => item.type === "user_message");
      // A page can begin mid-turn. Without the initiating message, even a final answer may
      // belong to a scheduled task or a guest. Treat mixed turns as out of scope as well.
      if (!users.some((item) => item.messageId === run.userMessageId)) continue;
      const reply = rows.findLast((item) => item.type === "assistant_message" && !item.delivery);
      const turn = (reply ? [...users, reply] : users).map((item) =>
        plainMessage(item, byId.get(item.messageId), run, botId, cutoff),
      );
      if (turn.every((message) => message !== null)) input.push(...turn);
    }
    const recent = recentText(input);
    if (!recent.some((message) => message.role === "user")) return null;
    // Projection writes can arrive out of timestamp order. Never shorten the quiet period.
    const lastActivity = items.reduce(
      (latest, item) => DateTime.max(latest, item.updatedAt),
      DateTime.max(shell.updatedAt, shell.latestRunCompletedAt ?? shell.updatedAt),
    );
    return {
      threadId,
      projectId: shell.projectId,
      modelSelection: shell.modelSelection,
      lastActivityAt: DateTime.formatIso(lastActivity),
      messages: recent,
    } satisfies HomeConversation;
  },
  Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }),
);
