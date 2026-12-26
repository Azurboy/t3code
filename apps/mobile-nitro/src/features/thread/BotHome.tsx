import { useAtomValue } from "@effect/atom-react";
import { botChats } from "@t3tools/client-runtime/bot-chats";
import { botProjectLabels } from "@t3tools/client-runtime/bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BotChatKind, BotProfile } from "@t3tools/contracts/bots";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink, openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { useComposerDraftsReady } from "../../state/composerDrafts.ts";
import { beginNewBotChat, botHomeDraftAtom, newChatDraftAtom } from "../../state/newChat.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentProjects, environmentThreadShells } from "../../state/threads.ts";
import { BotAvatar } from "../../ui/BotAvatar.tsx";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { BotFolderPicker } from "./BotFolderPicker.tsx";

export function BotHome(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: BotProfile;
  readonly onBack: () => void;
  readonly onEdit?: () => void;
  readonly onNavigate: (navigate: () => void) => void;
}) {
  const { environmentId, bot } = props;
  const m = useMessages();
  const theme = useTheme();
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const scratchRoot = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.scratchWorkspaceRoot,
  );
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom).filter(
    (project) => project.environmentId === environmentId,
  );
  const projectNames = botProjectLabels(projects, {
    root: scratchRoot,
    label: m(msg("No project")),
  });
  const { home, chats, items } = botChats(
    threads.filter((thread) => thread.environmentId === environmentId),
    bot.id,
  );
  const draftsReady = useComposerDraftsReady();
  const homeDraft = useAtomValue(botHomeDraftAtom({ environmentId, botId: bot.id }));
  const [showItems, setShowItems] = useState(false);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const open = (thread: EnvironmentThreadShell) => {
    props.onNavigate(() => openAppLink({ kind: "thread", environmentId, threadId: thread.id }));
  };
  const start = (target: ProjectId, botChat: BotChatKind) => {
    props.onNavigate(() => {
      beginNewBotChat(
        { environmentId, projectId: target },
        { botId: bot.id, botRevision: bot.revision, botChat },
        bot.defaultModelSelection,
      );
      openNewChatWithDraft();
    });
  };
  const openHome = async () => {
    if (request.current) return;
    if (home) return open(home);
    if (homeDraft === "loading") return;
    if (homeDraft) {
      props.onNavigate(() => {
        appAtomRegistry.set(newChatDraftAtom, homeDraft);
        openNewChatWithDraft();
      });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setOpening(true);
    setFailed(false);
    const result = await runAtomCommand(
      appAtomRegistry,
      projectEnvironment.openScratch,
      { environmentId, input: {} },
      { signal: controller.signal, reportFailure: false },
    );
    if (controller.signal.aborted) return;
    request.current = null;
    setOpening(false);
    if (result._tag === "Success") start(result.value.id, "home");
    else setFailed(true);
  };
  const sections = showItems
    ? [
        { label: m(msg("Needs you")), rows: items.needsYou },
        { label: m(msg("Blocked")), rows: items.blocked },
        { label: m(msg("In progress")), rows: items.inProgress },
        { label: m(msg("Recent")), rows: items.recent },
        { label: m(msg("Closed")), rows: items.closed },
      ]
    : [{ label: m(msg("Recent")), rows: chats }];
  return (
    <>
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <Button
          label={m(msg("Bots"))}
          compact
          icon="chevron.left"
          tone="text"
          disabled={opening}
          onPress={props.onBack}
        />
        {props.onEdit ? (
          <Button
            label={m(msg("Edit"))}
            compact
            tone="text"
            disabled={opening}
            onPress={props.onEdit}
          />
        ) : null}
      </View>
      <View layout={{ alignItems: "center", gap: 4 }}>
        <BotAvatar bot={bot} size={36} />
        <Text fontSize={20} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
          {bot.name}
        </Text>
        <Text fontSize={14} color={theme.muted} numberOfLines={1}>
          {presentation?.entry.target.label ?? ""}
        </Text>
      </View>
      <Button
        label={m(msg("Home chat"))}
        tone="primary"
        fullWidth
        disabled={
          opening ||
          (!home && (!draftsReady || homeDraft === "loading" || (!homeDraft && !scratchRoot)))
        }
        onPress={() => void openHome()}
      />
      {failed ? (
        <Text fontSize={14} color={theme.danger}>
          {m(msg("Could not start without a project"))}
        </Text>
      ) : null}
      <BotFolderPicker
        environmentId={environmentId}
        disabled={opening}
        onBusy={setOpening}
        onChoose={(id) => start(id, "chat")}
      />
      <View layout={{ flexDirection: "row", gap: 8 }}>
        <Button
          label={m(msg("Chats"))}
          compact
          tone={!showItems ? "primary" : "secondary"}
          onPress={() => setShowItems(false)}
        />
        <Button
          label={m(msg("Items"))}
          compact
          tone={showItems ? "primary" : "secondary"}
          onPress={() => setShowItems(true)}
        />
      </View>
      {sections.every(({ rows }) => rows.length === 0) ? (
        <Text fontSize={14} color={theme.muted}>
          {showItems ? m(msg("No items yet")) : m(msg("No chats yet"))}
        </Text>
      ) : null}
      {sections.map(({ label, rows }) =>
        rows.length > 0 ? (
          <GroupedSection key={label} title={label} separated>
            {rows.map((thread) => (
              <GroupedRow
                key={thread.id}
                title={thread.title}
                subtitle={projectNames.get(thread.projectId) ?? m(msg("Project unavailable"))}
                subtitleLines={2}
                disabled={opening}
                chevron
                onPress={() => open(thread)}
              />
            ))}
          </GroupedSection>
        ) : null,
      )}
    </>
  );
}
