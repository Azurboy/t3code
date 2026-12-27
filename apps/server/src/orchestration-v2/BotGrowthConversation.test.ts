import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  GuestMessageId,
  MessageId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { botTaskPrompt } from "@t3tools/shared/bots";

import {
  makeDynamicToolItem,
  makeMessage,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { makeReviewer } from "../bots/BotGrowth.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { readBotGrowthConversation } from "./BotGrowthConversation.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const database = ProjectionStore.layer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provide(SqlitePersistence.layerMemory),
);
const at = (second: number) => DateTime.makeUnsafe(1_800_000_000_000 + second * 1000);
const iso = (second: number) => DateTime.formatIso(at(second));
const bot = { id: "writer", kind: "home" } as const;
const home = makeThread(ThreadId.make("home"), at(0), { bot });
const read = (since = iso(0)) => readBotGrowthConversation(bot.id, since);

const addTurn = Effect.fnUntraced(function* (
  ordinal: number,
  overrides: {
    threadId?: ThreadId;
    run?: Partial<OrchestrationV2Run>;
    user?: Partial<OrchestrationV2ConversationMessage>;
    reply?: string;
    missingInput?: boolean;
  } = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = overrides.threadId ?? home.id;
  const runId = RunId.make(`run-${ordinal}`);
  const time = at(ordinal * 10);
  const run = makeRun(threadId, runId, time, { ordinal, ...overrides.run });
  yield* store.apply(runEvent(runId, "run.created", run));
  const user = makeMessage(threadId, run.userMessageId, time, {
    runId,
    role: "user",
    text: "Own input",
    ...overrides.user,
  });
  if (!overrides.missingInput) yield* store.apply(messageUpdatedEvent(user.id, user));
  const item = makeTurnItem(threadId, TurnItemId.make(`item-${user.id}`), time, {
    type: "user_message",
    ordinal: 10 * ordinal,
    messageId: user.id,
    runId,
    createdBy: user.createdBy,
    creationSource: user.creationSource,
    inputIntent: "turn_start",
    text: user.text,
    attachments: user.attachments,
  });
  yield* store.apply(turnItemUpdatedEvent(item.id, item));
  if (!overrides.reply) return;
  for (const [i, text] of ["Progress", overrides.reply, "Async notice"].entries()) {
    const sent = at(ordinal * 10 + i + 1);
    const message = makeMessage(threadId, MessageId.make(`${runId}-reply-${i}`), sent, {
      runId,
      text,
    });
    const reply = makeTurnItem(threadId, TurnItemId.make(`item-${message.id}`), sent, {
      type: "assistant_message",
      ordinal: ordinal * 10 + i + 1,
      messageId: message.id,
      runId,
      streaming: false,
      text,
      ...(i === 0 ? { phase: "commentary" as const } : {}),
      ...(i === 2 ? { delivery: "async" as const } : {}),
    });
    yield* store.apply(messageUpdatedEvent(message.id, message));
    yield* store.apply(turnItemUpdatedEvent(reply.id, reply));
  }
});

it.effect("isolates owner turns and their final replies after consent in the one Bot Home", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* store.apply(threadCreatedEvent("home", home));
    const chat = makeThread(ThreadId.make("chat"), at(0), { bot: { ...bot, kind: "chat" } });
    yield* store.apply(threadCreatedEvent("chat", chat));
    yield* addTurn(1, { reply: "Started before consent" });
    yield* addTurn(2, { threadId: chat.id, reply: "Other project" });
    yield* addTurn(3, { user: { creationSource: "mobile" }, reply: "My answer" });
    yield* addTurn(4, {
      user: { createdBy: "agent", creationSource: "server" },
      reply: "Automation",
    });
    yield* addTurn(5, {
      user: { scheduledTaskId: ScheduledTaskId.make("task") },
      reply: "Scheduled",
    });
    yield* addTurn(6, {
      user: {
        context: {
          version: 1,
          records: [],
          guest: {
            guestMessageId: GuestMessageId.make("guest"),
            name: "Visitor",
            text: "A guest",
          },
        },
      },
      reply: "Guest",
    });
    yield* addTurn(7, {
      user: { context: { version: 1, records: [], botId: "second", botRevision: 1 } },
      reply: "Delegation",
    });
    yield* addTurn(8, {
      user: { text: "[Private](t3-context://v1/thread/other)" },
      reply: "Reference",
    });
    yield* addTurn(9, {
      run: { providerInstanceId: ProviderInstanceId.make("other") },
      reply: "Other provider",
    });
    yield* addTurn(10, { missingInput: true, reply: "Orphan" });
    yield* addTurn(11, {
      user: {
        attachments: [
          { type: "image", id: "image", name: "chart.png", mimeType: "image/png", sizeBytes: 128 },
        ],
      },
      reply: "Attachment contents",
    });
    yield* addTurn(12, {
      user: {
        text: "My follow-up",
        context: { version: 1, records: [], botId: bot.id, botChat: "home", botRevision: 1 },
      },
    });
    const tool = makeDynamicToolItem(home.id, TurnItemId.make("tool"), at(121), {
      ordinal: 121,
      runId: RunId.make("run-12"),
    });
    yield* store.apply(turnItemUpdatedEvent("tool", tool));
    assert.deepEqual(yield* read(iso(10)), {
      threadId: home.id,
      projectId: home.projectId,
      modelSelection: home.modelSelection,
      lastActivityAt: iso(121),
      messages: [
        { role: "user", text: "Own input", createdAt: iso(30) },
        { role: "assistant", text: "My answer", createdAt: iso(32) },
        { role: "user", text: "My follow-up", createdAt: iso(120) },
      ],
    });
    assert.isNull(yield* read(iso(120)));
    assert.isNull(yield* readBotGrowthConversation("other", iso(0)));
    yield* addTurn(13, { run: { status: "running" } });
    assert.isNull(yield* read());
  }).pipe(Effect.provide(database)),
);

it.effect("ignores unavailable, linked and inherited Homes even with recent local messages", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const unavailable = [
      { archivedAt: at(1) },
      { deletedAt: at(1) },
      { linkOrigin: { sessionId: "remote", label: "Remote", adopted: true } },
      {
        lineage: {
          rootThreadId: home.id,
          parentThreadId: home.id,
          relationshipToParent: "subagent",
        },
      },
    ] as const;
    for (const [i, overrides] of unavailable.entries()) {
      const id = `unavailable-${i}`;
      const thread = makeThread(ThreadId.make(id), at(0), {
        bot: { id, kind: "home" },
        ...overrides,
      });
      yield* store.apply(threadCreatedEvent(id, thread));
      yield* addTurn(i + 1, { threadId: thread.id });
      assert.isNull(yield* readBotGrowthConversation(id, iso(0)));
    }
  }).pipe(Effect.provide(database)),
);

it.effect("reviews the real Home projection and applies only the new habit to the next task", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const settings = yield* ServerSettingsService;
    yield* store.apply(threadCreatedEvent("initial", home));
    yield* addTurn(1, { user: { text: "Before opting in" } });
    yield* TestClock.setTime(DateTime.toEpochMillis(at(15)));
    yield* settings.updateSettings({
      botProfilesBase: [],
      botProfiles: [
        {
          id: bot.id,
          name: "Writer",
          revision: 1,
          avatar: "",
          prompt: "I help with choices.",
          skills: [],
          memory: "",
          growth: { enabled: true, traits: [] },
        },
      ],
    });
    for (let i = 2; i <= 13; i++)
      yield* addTurn(i, { user: { text: "Show an example " + i }, reply: "Here is one." });
    const habit = "I like to illustrate choices with a short example.";
    let prompt = "";
    const review = yield* makeReviewer({
      read: (id, since) =>
        readBotGrowthConversation(id, since).pipe(
          Effect.provideService(ProjectionStore.ProjectionStoreV2, store),
        ),
      isScratch: (id) => Effect.succeed(id === home.projectId),
      generate: (input) => {
        prompt = input.prompt;
        return Effect.succeed({ trait: habit, replaces: null });
      },
    });
    yield* TestClock.adjust("3 days");
    yield* review;
    assert.include(prompt, "Show an example 13");
    assert.include(prompt, "Here is one.");
    assert.notMatch(prompt, /Before opting in|Progress|Async notice/);
    const next = botTaskPrompt((yield* settings.getSettings).botProfiles![0]!, "Help me choose");
    assert.include(next, habit);
    assert.notMatch(next, /Show an example|Here is one/);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        database,
        ServerSettingsService.layerTest(),
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-projected-growth-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  ),
);

it.effect("keeps the newest lines in time order and bounds line and total size", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* store.apply(threadCreatedEvent("home", home));
    yield* addTurn(1, {
      user: { text: Array.from({ length: 410 }, (_, i) => String(i)).join("\n") },
    });
    const lines = (yield* read())?.messages[0]?.text.split("\n");
    assert.equal(lines?.length, 400);
    assert.equal(lines?.at(0), "10");
    assert.equal(lines?.at(-1), "409");
    yield* addTurn(2, { user: { text: ("文".repeat(700) + "\n").repeat(60) } });
    yield* addTurn(3, { user: { text: "Newest" } });
    const messages = (yield* read())?.messages ?? [];
    assert.equal(messages.at(-1)?.text, "Newest");
    assert.equal(messages.map((m) => m.text).join("\n").length, 24000);
    assert.equal(
      Math.max(...messages.flatMap((m) => m.text.split("\n").map((line) => line.length))),
      500,
    );
  }).pipe(Effect.provide(database)),
);
