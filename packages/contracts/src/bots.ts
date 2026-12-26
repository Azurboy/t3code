import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const BOT_LIMITS = {
  profiles: 64,
  name: 48,
  avatar: 16,
  prompt: 6000,
  skills: 24,
  skill: 96,
  memory: 3000,
} as const;

export const BotId = TrimmedNonEmptyString.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,80}$/));
export const BotRevision = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2147483647 }));
export const BotChatKind = Schema.Literals(["home", "chat"]);
export type BotChatKind = typeof BotChatKind.Type;

export const ThreadBot = Schema.Struct({
  id: BotId,
  kind: Schema.Literals(["home", "chat", "task"]),
});
export type ThreadBot = typeof ThreadBot.Type;

export const BotProfileRevision = Schema.Struct({
  botId: BotId,
  botRevision: BotRevision,
});
export const BotSelection = Schema.Struct({
  ...BotProfileRevision.fields,
  botChat: Schema.optionalKey(BotChatKind),
});
export type BotSelection = typeof BotSelection.Type;

export const OptionalBotFields = {
  botId: Schema.optional(BotId),
  botRevision: Schema.optional(BotRevision),
};

export const BotProfile = Schema.Struct({
  id: BotId,
  revision: BotRevision,
  /** @deprecated Kept only to round-trip untouched profiles to older hosts. Chats select their own project. */
  defaultProjectId: Schema.optionalKey(ProjectId),
  name: TrimmedNonEmptyString.check(
    Schema.isMaxLength(BOT_LIMITS.name),
    Schema.isPattern(/^[^\r\n]+$/),
  ),
  avatar: Schema.String.check(Schema.isMaxLength(BOT_LIMITS.avatar)),
  prompt: Schema.String.check(Schema.isMaxLength(BOT_LIMITS.prompt)),
  skills: Schema.Array(
    TrimmedNonEmptyString.check(
      Schema.isMaxLength(BOT_LIMITS.skill),
      Schema.isPattern(/^[^\r\n,，]+$/),
    ),
  ).check(Schema.isMaxLength(BOT_LIMITS.skills)),
  memory: Schema.String.check(Schema.isMaxLength(BOT_LIMITS.memory)),
});
export type BotProfile = typeof BotProfile.Type;
export const BotProfiles = Schema.Array(BotProfile).check(
  Schema.isMaxLength(BOT_LIMITS.profiles),
  Schema.makeFilter(
    (bots) =>
      new Set(bots.map((bot) => bot.id)).size === bots.length &&
      new Set(bots.map((bot) => bot.name.normalize("NFKC").toLowerCase())).size === bots.length,
  ),
);
