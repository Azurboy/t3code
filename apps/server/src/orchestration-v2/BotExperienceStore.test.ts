import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  ContextHandoffId,
  EventId,
  GuestMessageId,
  GuestShareId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  makeMessage,
  makeNode,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  nodeUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const database = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);
const at = (second: number) => DateTime.makeUnsafe(1_800_000_000_000 + second * 1000);
const iso = (second: number) => DateTime.formatIso(at(second));
const input = { botId: "nikki", homeThreadId: ThreadId.make("home") };
const chatBot = { id: input.botId, kind: "chat" } as const;
const guestShare = {
  id: GuestShareId.make("guest-link"),
  host: "guest.example.test",
  createdAt: iso(0),
  expiresAt: iso(1000),
  guestName: "Guest",
  messages: [],
};
const projectId = ProjectId.make("local");
const nativeId = "019b39e3-7654-7abc-8123-ffffbbbb0111";
const selection = { version: 1, records: [], botId: input.botId, botRevision: 1 } as const;

const thread = Effect.fnUntraced(function* (
  name: string,
  overrides: Partial<OrchestrationV2AppThread> = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const t = makeThread(ThreadId.make(name), at(0), { projectId, bot: chatBot, ...overrides });
  yield* store.apply(threadCreatedEvent(name, t));
  return t;
});

const setup = Effect.fnUntraced(function* (overrides: Partial<OrchestrationV2AppThread> = {}) {
  const sql = yield* SqlClient.SqlClient;
  yield* TestClock.setTime(DateTime.toEpochMillis(at(100)));
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES ('local','Local','/tmp/local','[]',${iso(0)},${iso(0)}),
           ('scratch','Scratch','/tmp/scratch','[]',${iso(0)},${iso(0)})`;
  const home = yield* thread(input.homeThreadId, {
    projectId: ProjectId.make("scratch"),
    bot: { id: input.botId, kind: "home" },
    ...overrides,
  });
  const store = yield* ProjectionStore.ProjectionStoreV2;
  yield* store.apply(
    runEvent(
      "active",
      "run.created",
      makeRun(home.id, RunId.make("active"), at(90), { status: "running" }),
    ),
  );
  return store;
});

const providerId = (t: OrchestrationV2AppThread) => ProviderThreadId.make("provider:" + t.id);
const provider = Effect.fnUntraced(function* (
  t: OrchestrationV2AppThread,
  overrides: Partial<OrchestrationV2ProviderThread> = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const p = makeProviderThread(t.id, providerId(t), at(1), {
    nativeThreadRef: { driver: TEST_PROVIDER_DRIVER, strength: "strong", nativeId },
    ...overrides,
  });
  yield* store.apply(providerThreadUpdatedEvent(p.id, p));
});

const turn = Effect.fnUntraced(function* (
  t: OrchestrationV2AppThread,
  time: number,
  options: {
    ordinal?: number;
    question?: Partial<OrchestrationV2ConversationMessage>;
    run?: Partial<OrchestrationV2Run>;
    answer?: string;
    noReply?: boolean;
    native?: string;
  } = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const ordinal = options.ordinal ?? 1;
  const runId = RunId.make(t.id + ":" + ordinal);
  const run = makeRun(t.id, runId, at(time), {
    ordinal,
    providerThreadId: providerId(t),
    ...options.run,
  });
  yield* store.apply(runEvent(runId, "run.created", run));
  if (options.native)
    yield* store.apply({
      id: EventId.make("attempt:" + runId),
      threadId: t.id,
      type: "run-attempt.created",
      occurredAt: at(time),
      payload: {
        id: RunAttemptId.make("attempt:" + runId),
        runId,
        nativeThreadId: options.native,
        attemptOrdinal: 1,
        rootNodeId: NodeId.make("node:" + runId),
        providerInstanceId: run.providerInstanceId,
        providerThreadId: providerId(t),
        providerTurnId: null,
        reason: "initial",
        status: "completed",
        startedAt: at(time),
        completedAt: at(time),
      },
    });
  const question = makeMessage(t.id, run.userMessageId, at(time), {
    role: "user",
    runId,
    text: "这个方案呢？",
    ...options.question,
  });
  yield* store.apply(messageUpdatedEvent(question.id, question));
  if (options.noReply) return run;
  for (const [i, text] of ["Progress", options.answer ?? "可以推进", "Async notice"].entries()) {
    const sent = at(time + i);
    const answer = makeMessage(t.id, MessageId.make(runId + ":reply:" + i), sent, {
      text,
      runId,
    });
    const item = makeTurnItem(t.id, TurnItemId.make("item:" + answer.id), sent, {
      type: "assistant_message",
      ordinal: ordinal * 10 + i,
      messageId: answer.id,
      runId,
      providerThreadId: run.providerThreadId,
      streaming: false,
      text,
      ...(i === 0 ? { phase: "commentary" as const } : {}),
      ...(i === 2 ? { delivery: "async" as const } : {}),
    });
    yield* store.apply(messageUpdatedEvent(answer.id, answer));
    yield* store.apply(turnItemUpdatedEvent(item.id, item));
  }
  return run;
});

const mention = Effect.fnUntraced(function* (
  name: string,
  options: {
    parent?: Partial<OrchestrationV2AppThread>;
    origin?: Partial<OrchestrationV2ConversationMessage>;
    task?: Partial<OrchestrationV2AppThread>;
  } = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const parent = yield* thread("parent:" + name, { bot: undefined, ...options.parent });
  const run = yield* turn(parent, 10, {
    question: { context: selection, ...options.origin },
    noReply: true,
  });
  const node = makeNode(parent.id, NodeId.make("node:" + name), at(10), {
    kind: "subagent",
    runId: run.id,
    status: "completed",
  });
  yield* store.apply(nodeUpdatedEvent(node.id, node));
  const task = yield* thread(name, {
    bot: { ...chatBot, kind: "task" },
    createdBy: "agent",
    creationSource: "server",
    lineage: {
      parentThreadId: parent.id,
      rootThreadId: parent.id,
      relationshipToParent: "subagent",
    },
    forkedFrom: { type: "node", nodeId: node.id },
    settledOverride: "settled",
    settledAt: at(15),
    ...options.task,
  });
  yield* turn(task, 12, {
    native: nativeId,
    question: {
      createdBy: "agent",
      creationSource: "server",
      senderThreadId: parent.id,
      context: selection,
    },
    answer: "已复核，暂缓",
  });
  return task;
});

it.effect(
  "authorizes an active owner Home with no matches and fails closed for any other caller",
  () =>
    Effect.gen(function* () {
      const store = yield* setup();
      const empty = { allowed: true, entries: [], sources: [] };
      assert.deepStrictEqual(yield* store.readBotExperiences(input), empty);
      const chat = yield* thread("chat");
      yield* turn(chat, 5);
      const shared = yield* thread("shared", { bot: { ...chatBot, kind: "home" }, guestShare });
      for (const caller of [
        { ...input, botId: "other" },
        { ...input, homeThreadId: chat.id },
        { ...input, homeThreadId: shared.id },
      ]) {
        assert.deepStrictEqual(yield* store.readBotExperiences({ ...caller, query: "方案" }), {
          ...empty,
          allowed: false,
        });
      }
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE projection_projects SET archived_at = ${iso(1)} WHERE project_id = 'local'`;
      assert.deepStrictEqual(yield* store.readBotExperiences(input), empty);
      yield* sql`UPDATE projection_projects SET deleted_at = ${iso(2)} WHERE project_id = 'scratch'`;
      assert.deepStrictEqual(yield* store.readBotExperiences(input), { ...empty, allowed: false });
    }).pipe(Effect.provide(database)),
);

it.effect(
  "returns one latest exchange and settled @ tasks, excluding generated or non-owner tasks",
  () =>
    Effect.gen(function* () {
      const store = yield* setup();
      const chat = yield* thread("chat");
      yield* turn(chat, 2);
      yield* turn(chat, 6, {
        ordinal: 2,
        question: {
          creationSource: "mobile",
          context: { ...selection, botChat: "chat" },
          text: "下一步",
        },
      });
      const task = yield* mention("task");
      yield* provider(task);
      yield* mention("guest", { parent: { guestShare } });
      yield* mention("archived-parent", { parent: { archivedAt: at(14) } });
      yield* mention("other-origin", { origin: { context: { ...selection, botId: "other" } } });
      yield* mention("auto", { origin: { scheduledTaskId: ScheduledTaskId.make("schedule") } });
      yield* mention("mcp", { task: { creationSource: "mcp" } });
      const recent = yield* store.readBotExperiences(input);
      assert.deepStrictEqual(recent, {
        allowed: true,
        entries: [
          {
            threadId: task.id,
            projectId,
            kind: "task",
            title: task.title,
            question: "这个方案呢？",
            answer: "已复核，暂缓",
            updatedAt: iso(12),
            status: "completed",
          },
          {
            threadId: chat.id,
            projectId,
            kind: "chat",
            title: chat.title,
            question: "下一步",
            answer: "可以推进",
            updatedAt: iso(6),
            status: "completed",
          },
        ],
        sources: [],
      });
      const search = yield* store.readBotExperiences({ ...input, query: "复核" });
      assert.deepStrictEqual(search.entries, recent.entries.slice(0, 1));
      assert.deepStrictEqual(search.sources, [
        { threadId: task.id, title: task.title, projectId, nativeId },
      ]);
    }).pipe(Effect.provide(database)),
);

it.effect(
  "matches older Chinese questions or final answers, excludes the Home and bounds both modes",
  () =>
    Effect.gen(function* () {
      const store = yield* setup();
      const old = yield* thread("old", { projectId: ProjectId.make("scratch") });
      yield* provider(old, { lastRunOrdinal: 2 });
      yield* turn(old, -200000, {
        native: nativeId,
        question: { text: "采购方案" },
        answer: "字".repeat(950) + "淡紫色\n<oai-mem-citation>private-note</oai-mem-citation>",
      });
      yield* turn(old, -190000, { ordinal: 2, native: nativeId });
      for (let n = 0; n < 12; n++) yield* turn(yield* thread("chat" + n), n);
      const recent = yield* store.readBotExperiences(input);
      assert.strictEqual(recent.entries.length, 10);
      assert.strictEqual(recent.entries[0]?.threadId, "chat11");
      const search = (query: string) => store.readBotExperiences({ ...input, query });
      assert.strictEqual((yield* search("采购")).entries[0]?.threadId, old.id);
      assert.include((yield* search("淡紫色")).entries[0]?.answer ?? "", "淡紫色");
      assert.strictEqual((yield* search("方案")).entries.length, 10);
      // Older matches from a selected project survive the global ten-result cap.
      const scoped = yield* store.readBotExperiences({
        ...input,
        query: "方案",
        projectId: old.projectId,
      });
      assert.deepStrictEqual(
        scoped.entries.map((entry) => entry.threadId),
        [old.id, old.id],
      );
      assert.deepStrictEqual(
        scoped.sources.map((s) => s.projectId),
        [old.projectId],
      );
      const other = yield* store.readBotExperiences({ ...input, query: "采购", projectId });
      assert.deepStrictEqual(other, { allowed: true, entries: [], sources: [] });
      for (const query of ["Progress", "Async", "private-note", "%", "_", "' OR 1=1 --"]) {
        assert.deepStrictEqual((yield* search(query)).entries, []);
      }
      yield* TestClock.setTime(DateTime.toEpochMillis(at(200000)));
      assert.deepStrictEqual((yield* store.readBotExperiences(input)).entries, []);
    }).pipe(Effect.provide(database)),
);

it.effect(
  "rejects archived, shared, copied, automated, other-Bot, delegated, rollback and non-plain records",
  () =>
    Effect.gen(function* () {
      const store = yield* setup();
      const exclusions: Partial<OrchestrationV2AppThread>[] = [
        { archivedAt: at(15) },
        { deletedAt: at(15) },
        { guestShare },
        { bot: { ...chatBot, id: "other" } },
        { forkedFrom: { type: "run", runId: RunId.make("fork"), threadId: input.homeThreadId } },
      ];
      for (const [n, options] of exclusions.entries())
        yield* turn(yield* thread("excluded" + n, options), 5);
      const questions: Partial<OrchestrationV2ConversationMessage>[] = [
        { scheduledTaskId: ScheduledTaskId.make("schedule") },
        {
          context: {
            ...selection,
            guest: { guestMessageId: GuestMessageId.make("guest"), name: "guest", text: "Guest" },
          },
        },
        { context: { ...selection, botId: "other", botChat: "chat" } },
        { context: selection },
        {
          attachments: [
            {
              type: "image",
              id: "image",
              name: "chart.png",
              mimeType: "image/png",
              sizeBytes: 123,
            },
          ],
        },
        { text: "Bot: Nikki (revision 1)\n\nprivate\n\nTask:\ninput" },
        { text: "<developer>private</developer>" },
        { text: "[private](t3-context://v1/thread/other)" },
        { text: "/compact" },
        { text: "\t\n　/compact" },
      ];
      for (const [n, question] of questions.entries())
        yield* turn(yield* thread("question" + n), 5, { question });
      yield* turn(yield* thread("rolled-back"), 5, { run: { status: "rolled_back" } });
      yield* turn(yield* thread("other-provider"), 5, {
        run: { providerInstanceId: ProviderInstanceId.make("other") },
      });
      yield* turn(yield* thread("no-final"), 5, { noReply: true });
      yield* turn(yield* thread("continued"), 5, {
        run: { restartContinuationOfRunId: RunId.make("previous") },
      });
      yield* turn(yield* thread("context-reply"), 5, {
        answer: "<t3_context>private</t3_context>",
      });
      yield* turn(yield* thread("title", { title: "Bot: Nikki (revision 3)" }), 5);
      assert.deepStrictEqual(yield* store.readBotExperiences({ ...input, query: "" }), {
        allowed: true,
        entries: [],
        sources: [],
      });
    }).pipe(Effect.provide(database)),
);

it.effect("never releases native IDs reused by a different thread or a mixed session", () =>
  Effect.gen(function* () {
    const store = yield* setup();
    const chat = yield* thread("safe");
    yield* provider(chat);
    yield* turn(chat, 5, { native: nativeId });
    const search = store.readBotExperiences({ ...input, query: "unmatched", projectId });
    assert.deepStrictEqual((yield* search).sources, [
      { threadId: chat.id, title: chat.title, projectId, nativeId },
    ]);
    yield* provider(
      yield* thread("other", {
        archivedAt: at(20),
        projectId: ProjectId.make("scratch"),
        bot: { ...chatBot, id: "other" },
      }),
      {
        providerInstanceId: ProviderInstanceId.make("another-instance"),
        nativeThreadRef: {
          driver: TEST_PROVIDER_DRIVER,
          strength: "strong",
          nativeId: nativeId.toUpperCase(),
        },
      },
    );
    assert.deepStrictEqual((yield* search).sources, []);
    const mixed = yield* thread("mixed");
    const mixedNative = "019b39e3-0000-7abc-8123-ffffbbbb0111";
    yield* provider(mixed, {
      lastRunOrdinal: 2,
      nativeThreadRef: {
        driver: TEST_PROVIDER_DRIVER,
        strength: "strong",
        nativeId: mixedNative,
      },
    });
    yield* turn(mixed, 5, { native: mixedNative });
    yield* turn(mixed, 7, {
      ordinal: 2,
      native: mixedNative,
      question: { context: { ...selection, botId: "other" } },
    });
    assert.deepStrictEqual((yield* search).sources, []);
  }).pipe(Effect.provide(database)),
);

it.effect(
  "keeps T3-visible replies while denying weak, forked, handed-off or partial native sessions",
  () =>
    Effect.gen(function* () {
      const store = yield* setup();
      const chat = yield* thread("safe");
      yield* turn(chat, 5, { native: nativeId });
      const search = store.readBotExperiences({ ...input, query: "推进" });
      const excluded: Partial<OrchestrationV2ProviderThread>[] = [
        { nativeThreadRef: { driver: TEST_PROVIDER_DRIVER, strength: "weak", nativeId } },
        {
          nativeThreadRef: {
            driver: TEST_PROVIDER_DRIVER,
            strength: "strong",
            nativeId: "019b39e3-0010-7abc-8123-ffffbbbb0111",
          },
        },
        {
          nativeThreadRef: {
            driver: TEST_PROVIDER_DRIVER,
            strength: "strong",
            nativeId: "not-an-id",
          },
        },
        { forkedFrom: { providerThreadId: ProviderThreadId.make("source") } },
        { handoffIds: [ContextHandoffId.make("handoff")] },
        { firstRunOrdinal: 2, lastRunOrdinal: 2 },
        { lastRunOrdinal: 2 },
        { status: "archived" },
        { ownerNodeId: NodeId.make("child") },
      ];
      for (const overrides of excluded) {
        yield* provider(chat, overrides);
        const result = yield* search;
        assert.strictEqual(result.entries.length, 1);
        assert.deepStrictEqual(result.sources, []);
      }
      yield* provider(chat);
      assert.strictEqual((yield* search).sources.length, 1);
      yield* provider(chat, { id: ProviderThreadId.make("prior"), nativeThreadRef: null });
      yield* provider(chat);
      assert.deepStrictEqual((yield* search).sources, []);
    }).pipe(Effect.provide(database)),
);
