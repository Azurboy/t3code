import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotProfile } from "@t3tools/contracts/bots";
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages } from "gt-react";
import { createElement } from "react";

import { type ComposerThreadTarget, composerTargetKey } from "~/composerDraftStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { BotAvatar } from "../BotAvatar";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { cancelHeldComposerSend } from "./preparingComposerImages";

export type BotSelection = Pick<BotProfile, "name" | "avatar"> & {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly botRevision: number;
};

const selections = Atom.make<Readonly<Record<string, BotSelection>>>({}).pipe(Atom.keepAlive);

export function selectBot(
  target: ComposerThreadTarget,
  environmentId: EnvironmentId,
  bot: BotProfile,
) {
  const key = composerTargetKey(target);
  cancelHeldComposerSend(key);
  appAtomRegistry.set(selections, {
    ...appAtomRegistry.get(selections),
    [key]: {
      environmentId,
      botId: bot.id,
      botRevision: bot.revision,
      name: bot.name,
      avatar: bot.avatar,
    },
  });
}

export function readSelectedBot(target: ComposerThreadTarget): BotSelection | undefined {
  return appAtomRegistry.get(selections)[composerTargetKey(target)];
}

export function clearSelectedBot(target: ComposerThreadTarget, selection: BotSelection) {
  const key = composerTargetKey(target);
  const current = appAtomRegistry.get(selections);
  // A selection made while this send was in flight belongs to the next message.
  if (current[key] !== selection) return;
  const { [key]: _sent, ...remaining } = current;
  appAtomRegistry.set(selections, remaining);
}

function selectedProfile(
  selection: BotSelection,
  environmentId: EnvironmentId,
  profiles: readonly BotProfile[] | null | undefined,
) {
  if (selection.environmentId !== environmentId) return undefined;
  return profiles?.find(
    (bot) => bot.id === selection.botId && bot.revision === selection.botRevision,
  );
}

export function isCurrentBot(
  selection: BotSelection,
  environmentId: EnvironmentId,
  profiles: readonly BotProfile[] | null | undefined,
) {
  return selectedProfile(selection, environmentId, profiles) !== undefined;
}

export const BOT_MODEL_UNAVAILABLE = msg(
  "This bot’s model is unavailable. Choose another model to continue.",
);

export const BOT_NOT_AVAILABLE = msg(
  "The selected bot changed or is unavailable. Choose it again or remove it before sending.",
);

export function useBotBanner(
  target: ComposerThreadTarget,
  environmentId: EnvironmentId,
  profiles: readonly BotProfile[] | null | undefined,
): ComposerBannerStackItem | null {
  const m = useMessages();
  const key = composerTargetKey(target);
  const selection = useAtomValue(selections, (current) => current[key]);
  if (!selection) return null;
  const current = selectedProfile(selection, environmentId, profiles);
  return {
    id: "selected-bot",
    variant: current ? "info" : "warning",
    icon: createElement(BotAvatar, { bot: current ?? selection }),
    title: current ? m(msg`Ask ${{ name: selection.name }} on the next message`) : selection.name,
    description: current ? current.defaultModelSelection?.model : m(BOT_NOT_AVAILABLE),
    dismissLabel: m(msg("Remove bot from this message")),
    onDismiss: () => {
      cancelHeldComposerSend(key);
      clearSelectedBot(target, selection);
    },
  };
}
