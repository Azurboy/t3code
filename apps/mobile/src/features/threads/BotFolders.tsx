import { botChats } from "@t3tools/client-runtime/bot-chats";
import type { WorkspaceEnvironment } from "@t3tools/client-runtime/state/workspace";
import { botFolderSections, botProjectLabels } from "@t3tools/client-runtime/bots";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotProfile } from "@t3tools/contracts/bots";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { BotAvatar } from "../../components/ui/BotAvatar";
import { Sheet } from "../../components/ui/Sheet";
import { useServerConfigs } from "../../state/entities";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../../state/session";
import { newBotDraft } from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { BotFolderPicker } from "./BotFolderPicker";
import { ComposerBotsSheet } from "./ComposerBotsSheet";
import {
  ThreadListFolderHeader,
  ThreadListSectionDivider,
  ThreadListProjectFolderMoreRow,
} from "./thread-list-items";

interface FolderProps {
  readonly pane: "screen" | "sidebar";
  readonly threads: readonly EnvironmentThreadShell[];
  readonly projects: readonly EnvironmentProject[];
  readonly onSelect: (thread: EnvironmentThreadShell) => void;
}

// Both home and the drawer can be empty before a Bot starts its first conversation.
export function useBotFolders(
  props: FolderProps & {
    readonly environments: readonly Pick<
      WorkspaceEnvironment,
      "environmentId" | "connectionState"
    >[];
    readonly selectedEnvironmentId: EnvironmentId | null;
    readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
    readonly visible: boolean;
  },
) {
  const configs = useServerConfigs();
  const writable = useEnvironmentsWithScope(props.environments, AuthSettingsWriteScope);
  if (!props.visible) return null;
  const folders = botFolderSections(
    props.environments.map(({ environmentId, connectionState }) => ({
      environmentId,
      connectionState,
      environmentLabel: props.environmentLabelsById.get(environmentId) ?? environmentId,
    })),
    props.selectedEnvironmentId ?? "all",
    configs,
    (id) => writable.has(id),
  );
  return folders.length ? (
    <>
      {folders.map((folder) => (
        <BotFolders
          key={folder.environmentId}
          {...props}
          {...folder}
          scratchRoot={configs.get(folder.environmentId)?.scratchWorkspaceRoot}
        />
      ))}
    </>
  ) : null;
}

function BotFolders(
  props: FolderProps & {
    readonly environmentId: EnvironmentId;
    readonly scratchRoot: string | null | undefined;
    readonly canCreate: boolean;
    readonly bots: readonly BotProfile[];
    readonly hostLabel: string | undefined;
  },
) {
  const { environmentId, bots, pane, onSelect } = props;
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const canStart = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [showAll, setShowAll] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const active = bots.find((bot) => bot.id === choosing);
  const label = props.hostLabel;
  const threads = props.threads.filter((t) => t.environmentId === environmentId && t.bot);
  const projectNames = botProjectLabels(
    props.projects.filter((p) => p.environmentId === environmentId),
    { root: props.scratchRoot, label: m(msg("No project")) },
  );
  const close = () => setChoosing(null);
  return (
    <>
      <ThreadListSectionDivider
        pane={pane}
        label={label ? m(msg("Bots")) + " · " + label : m(msg("Bots"))}
        action={
          props.canCreate ? (
            <Pressable
              accessibilityLabel={label ? m(msg("New Bot")) + " · " + label : m(msg("New Bot"))}
              accessibilityRole="button"
              className="h-8 w-8 items-center justify-center active:opacity-60"
              hitSlop={6}
              onPress={() => setCreating(true)}
            >
              <SymbolView
                name="plus"
                size={14}
                tintColorClassName={
                  pane === "sidebar" ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
                }
                type="monochrome"
              />
            </Pressable>
          ) : null
        }
      />
      {creating && props.canCreate ? (
        <ComposerBotsSheet
          environmentId={environmentId}
          createOnly
          hostLabel={label}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {bots.map((bot) => {
        const open = expanded.has(bot.id);
        const { home, chats } = botChats(threads, bot.id);
        const rows = home ? [home, ...chats] : chats;
        return (
          <View key={bot.id}>
            <ThreadListFolderHeader
              pane={pane}
              title={bot.name}
              icon={<BotAvatar bot={bot} size={20} />}
              collapsed={!open}
              hiddenCount={rows.length}
              onToggle={() =>
                setExpanded((current) => {
                  const next = new Set(current);
                  if (next.has(bot.id)) next.delete(bot.id);
                  else next.add(bot.id);
                  return next;
                })
              }
              onNewThread={canStart ? () => setChoosing(bot.id) : undefined}
            />
            {open ? (
              <>
                <View className={pane === "sidebar" ? "pl-[38px] pr-3" : "pl-[45px] pr-5"}>
                  {rows.length === 0 ? (
                    <Text className="py-2 text-sm text-foreground-muted">
                      {m(msg("No chats yet"))}
                    </Text>
                  ) : null}
                  {(showAll === bot.id ? rows : rows.slice(0, 5)).map((thread) => (
                    <Pressable
                      accessibilityRole="button"
                      key={thread.id}
                      onPress={() => onSelect(thread)}
                      className="min-h-12 justify-center py-1.5 active:opacity-60"
                    >
                      <Text className="text-sm font-t3-medium" numberOfLines={1}>
                        {thread.title}
                      </Text>
                      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                        {thread === home
                          ? m(msg("Home chat"))
                          : (projectNames.get(thread.projectId) ?? m(msg("Project unavailable")))}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                {rows.length > 5 ? (
                  <ThreadListProjectFolderMoreRow
                    folderKey={bot.id}
                    pane={pane}
                    hiddenCount={showAll === bot.id ? 0 : rows.length - 5}
                    onPress={(id) => setShowAll(showAll === id ? null : id)}
                  />
                ) : null}
              </>
            ) : null}
          </View>
        );
      })}
      {canStart && active ? (
        <Sheet title={active.name} onClose={close}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            automaticallyAdjustKeyboardInsets
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="px-5 pt-2 pb-8"
          >
            <BotFolderPicker
              key={active.id}
              inline
              environmentId={environmentId}
              onChoose={(projectId) => {
                if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
                const draft = newBotDraft(environmentId, projectId, active, "chat");
                close();
                selectDetail({ name: "Thread", params: { draft } });
              }}
            />
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
