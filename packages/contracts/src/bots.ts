import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const BOT_LIMITS = {
  profiles: 64,
  name: 48,
  avatar: 16,
  avatarImage: 8192,
  prompt: 6000,
  skills: 24,
  skill: 96,
  memory: 3000,
  traits: 15,
  trait: 120,
} as const;

const JPEG_PREFIX = "data:image/jpeg;base64,";

/** Bound the full settings payload before decoding. Avatars never fetch remote content. */
export function isBotAvatarImage(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > BOT_LIMITS.avatarImage ||
    !value.startsWith(JPEG_PREFIX + "/9j/")
  ) {
    return false;
  }
  const payload = value.slice(JPEG_PREFIX.length);
  const decoded = Base64.decode(payload);
  if (Result.isFailure(decoded)) return false;
  const bytes = decoded.success;
  return bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9 && Base64.encode(bytes) === payload;
}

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

export const BotGrowth = Schema.Struct({
  enabled: Schema.Boolean,
  /** The host sets a new consent boundary whenever learning starts or a trait is forgotten. */
  since: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(32),
      Schema.makeFilter((value) => Number.isFinite(Date.parse(value))),
    ),
  ),
  traits: Schema.Array(
    Schema.Struct({
      date: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
      text: TrimmedNonEmptyString.check(
        Schema.isMaxLength(BOT_LIMITS.trait * 2),
        Schema.isPattern(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u),
        Schema.makeFilter((text) => Array.from(text).length <= BOT_LIMITS.trait),
      ),
    }),
  ).check(Schema.isMaxLength(BOT_LIMITS.traits)),
});
export type BotGrowth = typeof BotGrowth.Type;

export const BotProfile = Schema.Struct({
  id: BotId,
  revision: BotRevision,
  /** @deprecated Kept only to round-trip untouched profiles to older hosts. Chats select their own project. */
  defaultProjectId: Schema.optionalKey(ProjectId),
  /** Only seeds new conversations and delegations. Older clients omit it, null clears it. */
  defaultModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  name: TrimmedNonEmptyString.check(
    Schema.isMaxLength(BOT_LIMITS.name),
    Schema.isPattern(/^[^\r\n]+$/),
  ),
  avatar: Schema.String.check(Schema.isMaxLength(BOT_LIMITS.avatar)),
  /** Absent on legacy clients. Only an explicit null clears a stored photo. */
  avatarImage: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.makeFilter(isBotAvatarImage))),
  ),
  prompt: Schema.String.check(Schema.isMaxLength(BOT_LIMITS.prompt)),
  skills: Schema.Array(
    TrimmedNonEmptyString.check(
      Schema.isMaxLength(BOT_LIMITS.skill),
      Schema.isPattern(/^[^\r\n,，]+$/),
    ),
  ).check(Schema.isMaxLength(BOT_LIMITS.skills)),
  memory: Schema.String.check(Schema.isMaxLength(BOT_LIMITS.memory)),
  growth: Schema.optionalKey(BotGrowth),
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
