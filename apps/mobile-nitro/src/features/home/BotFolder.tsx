import { useAtomValue } from "@effect/atom-react";
import { botChats } from "@t3tools/client-runtime/bot-chats";
import { botProjectLabels } from "@t3tools/client-runtime/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { openAppLink, openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { useComposerDraftsReady } from "../../state/composerDrafts.ts";
import { beginNewBotChat } from "../../state/newChat.ts";
import {
  readEnvironmentScope,
  serverEnvironment,
  useEnvironmentScope,
} from "../../state/server.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { useTheme } from "../../ui/theme.ts";
import { GroupedRow } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { openComposerBotsSheet } from "../thread/ComposerBotsSheet.tsx";
import { BotFolderPicker } from "../thread/BotFolderPicker.tsx";
import { ProjectFolderHeader, ProjectFolderMoreRow } from "./ThreadListParts.tsx";

interface BotTarget {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
}

export function BotFolderHeading(props: {
  readonly environmentId: EnvironmentId;
  readonly hostLabel: string | undefined;
  readonly canCreate: boolean;
  readonly sidebarPane: boolean;
}) {
  const m = useMessages();
  const theme = useTheme();
  const color = props.sidebarPane ? theme.drawerForegroundMuted : theme.muted;
  const { environmentId, hostLabel } = props;
  const suffix = hostLabel ? " · " + hostLabel : "";
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        marginTop: 8,
        paddingLeft: 20,
        paddingRight: props.sidebarPane ? 10 : 12,
      }}
    >
      <Text fontSize={13} fontWeight="medium" numberOfLines={1} color={color} layout={{ flex: 1 }}>
        {m(msg("Bots")) + suffix}
      </Text>
      {props.canCreate ? (
        <Pressable
          accessibilityTitle={m(msg("New Bot")) + suffix}
          layout={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}
          onPress={() => openComposerBotsSheet({ createOnly: true, environmentId, hostLabel })}
        >
          <Icon name="plus" size={14} color={color} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function BotFolder(
  props: BotTarget & {
    readonly sidebarPane: boolean;
    readonly expanded: boolean;
    readonly onToggle: () => void;
  },
) {
  const { environmentId, botId } = props;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const bot = config?.settings.botProfiles?.find((entry) => entry.id === botId);
  const canStart = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const ready = useComposerDraftsReady();
  const [selecting, setSelecting] = useState(false);
  if (!bot || config?.botChats !== true) return null;
  const picking = selecting && canStart && ready;
  return (
    <View>
      <ProjectFolderHeader
        scope={{
          title: bot.name,
          botAvatar: bot,
        }}
        collapsed={!props.expanded && !picking}
        hiddenCount={0}
        dot={null}
        onToggle={() => {
          if (picking) setSelecting(false);
          else props.onToggle();
        }}
        onNewThread={canStart && ready ? () => setSelecting(!selecting) : undefined}
        sidebarPane={props.sidebarPane}
      />
      {picking ? (
        <View layout={{ paddingHorizontal: 16 }}>
          <BotFolderPicker
            inline
            environmentId={environmentId}
            onChoose={(projectId) => {
              if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
              setSelecting(false);
              beginNewBotChat(
                { environmentId, projectId },
                { botId, botRevision: bot.revision, botChat: "chat" },
                bot.defaultModelSelection,
              );
              openNewChatWithDraft();
            }}
          />
        </View>
      ) : props.expanded ? (
        <BotHistory
          environmentId={environmentId}
          botId={botId}
          sidebarPane={props.sidebarPane}
          scratchRoot={config.scratchWorkspaceRoot}
        />
      ) : null}
    </View>
  );
}

function BotHistory({
  environmentId,
  botId,
  sidebarPane,
  scratchRoot,
}: BotTarget & { readonly sidebarPane: boolean; readonly scratchRoot: string | null | undefined }) {
  const m = useMessages();
  const [all, setAll] = useState(false);
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const projectNames = botProjectLabels(
    projects.filter((p) => p.environmentId === environmentId),
    { root: scratchRoot, label: m(msg("No project")) },
  );
  const { home, chats } = botChats(
    threads.filter((t) => t.environmentId === environmentId),
    botId,
  );
  const rows = home ? [home, ...chats] : chats;
  return (
    <>
      <View layout={{ paddingLeft: 24, paddingRight: 12 }}>
        {rows.length === 0 ? <GroupedRow title={m(msg("No chats yet"))} disabled /> : null}
        {(all ? rows : rows.slice(0, 5)).map((thread) => (
          <GroupedRow
            key={thread.id}
            title={thread.title}
            subtitle={
              thread === home
                ? m(msg("Home chat"))
                : (projectNames.get(thread.projectId) ?? m(msg("Project unavailable")))
            }
            subtitleLines={1}
            onPress={() => openAppLink({ kind: "thread", environmentId, threadId: thread.id })}
          />
        ))}
      </View>
      {rows.length > 5 ? (
        <ProjectFolderMoreRow
          sidebarPane={sidebarPane}
          hiddenCount={all ? 0 : rows.length - 5}
          onPress={() => setAll(!all)}
        />
      ) : null}
    </>
  );
}
