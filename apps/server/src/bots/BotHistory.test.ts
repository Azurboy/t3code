import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  GuestMessageId,
  MessageId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import {
  makeMessage,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import type {
  BotExperience,
  BotExperienceQuery,
  BotExperienceResult,
  BotExperienceSource,
} from "../orchestration-v2/BotExperienceStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { layer as storeLayer, ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { historyMatches, searchBotHistory } from "./BotHistory.ts";

const bot = {
  id: "nikki",
  name: "Nikki",
  revision: 1,
  prompt: "",
  avatar: "",
  skills: [],
  memory: "",
};
const input = {
  homeThreadId: ThreadId.make("home"),
  runId: RunId.make("active"),
  botId: bot.id,
  query: "cLiP",
};
const at = DateTime.makeUnsafe(1_800_000_000_000);
const scratch = ProjectId.make("scratch");
const projectId = ProjectId.make("website");
const other = ProjectId.make("personal");
const timestamp = DateTime.formatIso(at);
const home = makeThread(input.homeThreadId, at, {
  projectId: scratch,
  bot: { id: bot.id, kind: "home" },
});
const run = makeRun(home.id, input.runId, at, { status: "running" });
const owner = makeMessage(home.id, run.userMessageId, at, {
  role: "user",
  runId: run.id,
  text: "What did we decide for Clip?",
});
const source = (name: string): BotExperienceSource => ({
  threadId: ThreadId.make(name),
  nativeId: "codex-" + name,
  projectId,
  title: name,
});
const entry = (name: string): BotExperience => ({
  threadId: ThreadId.make(name),
  kind: "chat",
  title: name,
  projectId,
  status: "completed",
  question: "Clip?",
  answer: "Clip answer",
  updatedAt: timestamp,
});
const initial: BotExperienceResult = {
  allowed: true,
  entries: [entry("first")],
  sources: [source("fallback")],
};
const database = storeLayer.pipe(
  Layer.provide(NodeCrypto.layerDigest),
  Layer.provide(SqlitePersistence.layerMemory),
);
const layer = Layer.mergeAll(
  Layer.succeed(ManagedProjectFolders, {
    scratchRoot: Effect.succeedSome("/scratch"),
    settledScratchRoot: Effect.succeedSome("/scratch"),
    relocateScratchProject: Effect.void,
    ensureScratchProject: Effect.succeed({ projectId: scratch }),
    isScratchProject: (id) => Effect.succeed(id === scratch),
    folderForThread: () => Effect.succeedNone,
    namedProjectsRoot: "/projects",
    createNamedProject: ({ name }) =>
      Effect.succeed({ projectId: ProjectId.make(name), workspaceRoot: "/projects/" + name }),
  }),
  NodeServices.layer,
  ServerSettingsService.layerTest({ botProfiles: [bot] }),
);

const fixture = (
  options: {
    readonly run?: Partial<OrchestrationV2Run>;
    readonly message?: Partial<OrchestrationV2ConversationMessage>;
    readonly scratch?: boolean;
    readonly obeliskDisabled?: boolean;
    readonly first?: BotExperienceResult;
    readonly next?: BotExperienceResult;
    readonly endRunOnRecheck?: boolean;
  } = {},
) => {
  const reads: BotExperienceQuery[] = [];
  const setup = Effect.gen(function* () {
    const store = yield* ProjectionStoreV2;
    const fs = yield* FileSystem.FileSystem;
    const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-history-" });
    const thread = {
      ...home,
      ...(options.scratch === false ? { projectId } : {}),
      ...(options.obeliskDisabled ? { toolOverrides: { skills: { obelisk: false } } } : {}),
    };
    yield* store.apply(threadCreatedEvent("home", thread));
    yield* store.apply(runEvent("start", "run.created", { ...run, ...options.run }));
    yield* store.apply(messageUpdatedEvent("owner", { ...owner, ...options.message }));
    return { store, homeDir };
  }).pipe(Effect.orDie);
  const search = (overrides: Partial<Parameters<typeof searchBotHistory>[0]> = {}) =>
    Effect.gen(function* () {
      const { store, homeDir } = yield* setup;
      // Keep real persisted Home, run and message records. Control the history
      // snapshots independently, including changes while the fallback is running.
      const readBotExperiences = Effect.fnUntraced(function* (request: BotExperienceQuery) {
        reads.push(request);
        if (options.endRunOnRecheck) {
          yield* store.apply(
            runEvent("finish", "run.updated", { ...run, status: "completed", completedAt: at }),
          );
        }
        return (reads.length > 1 ? options.next : undefined) ?? options.first ?? initial;
      });
      return yield* searchBotHistory({ ...input, ...overrides }).pipe(
        Effect.provideService(ProjectionStoreV2, { ...store, readBotExperiences }),
        Effect.provideService(HostProcess.HomeDirectory, homeDir),
      );
    }).pipe(Effect.scoped, Effect.provide(database));
  return { reads, search };
};

it.effect("keeps T3 matches and skips native lookup when this Home disabled Obelisk", () =>
  Effect.gen(function* () {
    const { reads, search } = fixture({ obeliskDisabled: true });
    const matches = yield* search();
    assert.deepEqual(
      matches.map((m) => m.threadId),
      ["first"],
    );
    assert.lengthOf(reads, 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("scopes stored results by Bot and project before looking for native evidence", () =>
  Effect.gen(function* () {
    const { search, reads } = fixture({
      first: {
        allowed: true,
        entries: [
          { ...entry("hidden"), projectId: other },
          { ...entry("answer"), answer: "a".repeat(300) + "CLIP" + "b".repeat(300) },
          { ...entry("question"), answer: "Only in the question" },
          { ...entry("miss"), answer: "other", question: "unrelated" },
        ],
        sources: [source("answer"), { ...source("hidden"), projectId: other }],
      },
    });
    const matches = yield* search({ projectId });
    assert.deepEqual(reads, [
      { homeThreadId: home.id, botId: bot.id, query: input.query, projectId },
    ]);
    assert.deepEqual(
      matches.map((m) => [m.title, m.source, m.projectId]),
      [
        ["answer", "assistant", projectId],
        ["question", "user", projectId],
      ],
    );
    assert.equal(matches[0]?.snippet, "a".repeat(60) + "CLIP" + "b".repeat(176));
    assert.equal(matches[1]?.snippet, "Clip?");
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "returns up to the requested count, at most ten, without unnecessary fallback reads",
  () =>
    Effect.gen(function* () {
      const { search, reads } = fixture({
        first: { ...initial, entries: Array.from({ length: 12 }, (_, i) => entry("item-" + i)) },
      });
      assert.lengthOf(yield* search({ limit: 1 }), 1);
      assert.lengthOf(yield* search({ limit: 50 }), 10);
      assert.lengthOf(reads, 2);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "denies invalid searches, non-owner turns, invalid run bindings and other Bots before reading history",
  () =>
    Effect.gen(function* () {
      const { search, reads } = fixture();
      for (const invalid of [
        { botId: "other" },
        { query: "  " },
        { query: " x " },
        { query: "x".repeat(201) },
      ]) {
        assert.include(yield* Effect.flip(search(invalid)), { code: "capability_denied" });
      }
      assert.lengthOf(reads, 0);
      const messages: Partial<OrchestrationV2ConversationMessage>[] = [
        { id: MessageId.make("unrelated") },
        { runId: RunId.make("other") },
        { threadId: ThreadId.make("other") },
        { createdBy: "agent", creationSource: "server" },
        { scheduledTaskId: ScheduledTaskId.make("timer") },
        { senderThreadId: ThreadId.make("sender") },
        { context: { version: 1, records: [], botId: bot.id, botRevision: 1 } },
        {
          context: {
            version: 1,
            records: [],
            guest: { guestMessageId: GuestMessageId.make("visitor"), name: "Guest", text: "Clip" },
          },
        },
      ];
      for (const f of [
        fixture({ scratch: false }),
        fixture({ run: { status: "completed" } }),
        fixture({ run: { threadId: ThreadId.make("other") } }),
        ...messages.map((message) => fixture({ message })),
      ]) {
        assert.include(yield* Effect.flip(f.search()), { code: "capability_denied" });
        assert.lengthOf(f.reads, 0);
      }
    }).pipe(Effect.provide(layer)),
);

it.effect("rechecks both Home authority and stored messages after native lookup", () =>
  Effect.gen(function* () {
    const { search, reads } = fixture({
      message: { creationSource: "mobile" },
      next: { allowed: true, entries: [entry("new")], sources: [] },
    });
    assert.deepEqual(
      (yield* search()).map((match) => match.title),
      ["new"],
    );
    assert.lengthOf(reads, 2);
    for (const f of [
      fixture({ first: { ...initial, allowed: false } }),
      fixture({ next: { ...initial, allowed: false } }),
      fixture({ endRunOnRecheck: true }),
    ]) {
      assert.include(yield* Effect.flip(f.search()), { code: "capability_denied" });
    }
  }).pipe(Effect.provide(layer)),
);

it("keeps native hits only when both snapshots agree on thread, project and session", () => {
  const prior = ["kept", "closed", "changed", "moved", "unrelated", "duplicate"].map(source);
  const current: BotExperienceResult = {
    allowed: true,
    entries: [entry("duplicate")],
    sources: [
      { ...source("kept"), title: "renamed" },
      source("new"),
      source("duplicate"),
      source("unrelated"),
      { ...source("changed"), nativeId: "replacement" },
      { ...source("moved"), projectId: other },
    ],
  };
  const hits = [...prior, source("new"), source("kept")].map(({ threadId }) => ({
    threadId,
    timestamp,
    text: threadId === "unrelated" ? "no match" : "Clip native",
  }));
  const matches = historyMatches(input, current, prior, hits);
  assert.deepEqual(
    matches.map((m) => [m.title, m.source, m.snippet]),
    [
      ["duplicate", "assistant", "Clip answer"],
      ["renamed", "assistant", "Clip native"],
    ],
  );
  assert.deepEqual(historyMatches({ ...input, projectId: other }, current, prior, hits), []);
  assert.deepEqual(historyMatches(input, { ...current, allowed: false }, prior, hits), []);
});
