import { BotId, type BotProfile } from "@t3tools/contracts/bots";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { isStarterSoul } from "@t3tools/shared/orca/botSoul";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../config.ts";
import {
  type HomeConversation,
  readBotGrowthConversation,
} from "../orchestration-v2/BotGrowthConversation.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { forkParked } from "../serverActivation.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { evolveTraits, reflectionPrompt, schedule } from "./alma/soulGrowth.ts";

// Same scheduling and read watermark semantics as Alma (see alma/LICENSE).
// Persist only clocks, never the exchange, model output, or provider error.
const Review = Schema.Struct({
  id: BotId,
  since: Schema.String,
  readThrough: Schema.Int,
  next: Schema.Int,
});
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Review)));

function stillCurrent(current: ServerSettings, bot: BotProfile, home: HomeConversation) {
  return (
    current.botProfiles?.some((b) => Equal.equals(b, bot)) &&
    resolveProjectProviderInstanceEnabled(current, home.projectId, home.modelSelection.instanceId)
  );
}

export const makeReviewer = Effect.fn("BotGrowth.makeReviewer")(function* (input: {
  readonly read: (
    id: string,
    since: string,
  ) => Effect.Effect<
    HomeConversation | null,
    Effect.Error<ReturnType<typeof readBotGrowthConversation>>
  >;
  readonly isScratch: ManagedProjectFolders["Service"]["isScratchProject"];
  readonly generate: NonNullable<TextGeneration["Service"]["generateBotTrait"]>;
}) {
  const settings = yield* ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join((yield* ServerConfig).stateDir, "bot-growth.json");
  const waiting = new Map<string, number>();

  // A single serial loop belongs to the host. A connected phone never starts another one.
  return Effect.gen(function* () {
    const bots = (yield* settings.getSettings).botProfiles?.filter(
      (b) => b.growth?.enabled && b.growth.since && !isStarterSoul(b.prompt),
    );
    for (const id of waiting.keys()) if (!bots?.some((b) => b.id === id)) waiting.delete(id);
    if (!bots?.length) return;
    const records = new Map(
      (yield* fs.readFileString(filePath).pipe(
        Effect.flatMap(decode),
        Effect.catchIf(
          (e) => e._tag === "PlatformError" && e.reason._tag === "NotFound",
          () => Effect.succeed([]),
        ),
      ))
        .filter((entry) => bots.some((b) => b.id === entry.id && b.growth?.since === entry.since))
        .map((entry) => [entry.id, entry]),
    );
    const save = (entry: typeof Review.Type) => {
      records.set(entry.id, entry);
      return writeFileStringAtomically({
        filePath,
        contents: JSON.stringify(Array.from(records.values())),
      });
    };
    for (const bot of bots) {
      const { id, growth } = bot;
      if (!growth?.since) continue;
      const { since } = growth;
      const now = yield* Clock.currentTimeMillis;
      const last = records.get(id);
      const readThrough = Math.max(Date.parse(since), last?.readThrough ?? 0);
      if (
        !Number.isFinite(readThrough) ||
        now < Math.max(waiting.get(id) ?? 0, last?.next ?? readThrough + schedule.interval)
      )
        continue;
      const cutoff = DateTime.formatIso(DateTime.makeUnsafe(readThrough));
      yield* Effect.gen(function* () {
        const home = yield* input.read(id, cutoff);
        if (!home || home.messages.filter((m) => m.role === "user").length < schedule.minimum) {
          waiting.set(id, now + schedule.recount);
          return;
        }
        if (
          !(Date.parse(home.lastActivityAt) <= now - schedule.quiet) ||
          !(yield* input.isScratch(home.projectId)) ||
          !stillCurrent(yield* settings.getSettings, bot, home)
        )
          return;
        // Reserve a retry window before calling a metered model. A failed call or restart
        // must not turn into a request every tick, and it must not consume the conversation.
        yield* save({ id, since, readThrough, next: now + schedule.retry });
        const answer = yield* Effect.scoped(
          Effect.gen(function* () {
            const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-growth-" });
            return yield* input.generate({
              cwd,
              modelSelection: home.modelSelection,
              prompt: reflectionPrompt(bot, home),
            });
          }),
        ).pipe(Effect.timeout(schedule.timeout));
        // The bot, its Home, model or conversation may have changed while the model ran.
        const current = yield* settings.getSettings;
        if (
          !stillCurrent(current, bot, home) ||
          !(yield* input.isScratch(home.projectId)) ||
          !Equal.equals(home, yield* input.read(id, cutoff))
        )
          return;
        const traits = evolveTraits(
          growth.traits,
          answer,
          DateTime.formatIso(DateTime.makeUnsafe(now)).slice(0, 10),
        );
        if (traits === null) {
          // Nothing new. Don't invalidate a draft or an @mention on another device.
          yield* save({ id, since, readThrough: now, next: now + schedule.interval });
          return;
        }
        const profiles = current.botProfiles ?? [];
        yield* settings.updateSettings(
          {
            botProfiles: profiles.map((b) =>
              b.id === id ? { ...b, revision: b.revision + 1, growth: { ...growth, traits } } : b,
            ),
            botProfilesBase: profiles.map((b) => ({ botId: b.id, botRevision: b.revision })),
          },
          (latest) => stillCurrent(latest, bot, home) === true,
        );
        // Changing traits advances the settings boundary atomically with the new revision.
      }).pipe(
        Effect.catchCause(() => {
          waiting.set(id, now + schedule.retry);
          return Effect.logWarning("Bot growth review deferred");
        }),
      );
    }
  });
});

export const start = Effect.gen(function* () {
  const projections = yield* ProjectionStoreV2;
  const folders = yield* ManagedProjectFolders;
  const generate = (yield* TextGeneration).generateBotTrait;
  if (!generate) return;
  const tick = yield* makeReviewer({
    read: (id, since) =>
      readBotGrowthConversation(id, since).pipe(
        Effect.provideService(ProjectionStoreV2, projections),
      ),
    isScratch: folders.isScratchProject,
    generate,
  });
  yield* forkParked(
    Effect.sleep(schedule.tick).pipe(
      Effect.andThen(
        tick.pipe(Effect.catchCause(() => Effect.logWarning("Bot growth check deferred"))),
      ),
      Effect.forever,
    ),
  );
});
