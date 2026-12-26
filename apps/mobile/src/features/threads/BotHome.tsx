import { useAtomValue } from "@effect/atom-react";
import { botChats } from "@t3tools/client-runtime/bot-chats";
import { availableBotWorkspaces, resolveBotWorkspace } from "@t3tools/client-runtime/bots";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { BotChatKind, BotProfile } from "@t3tools/contracts/bots";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { useProjects } from "../../state/entities";
import { useEnvironmentPresentation } from "../../state/presentation";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  botHomeDraftAtom,
  composerDraftsLoadedAtom,
  createNewTaskDraft,
  updateComposerDraftSettings,
} from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { BotFolderPicker } from "./BotFolderPicker";

export function BotHome(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | undefined;
  readonly bot: BotProfile;
  readonly onBack: () => void;
  readonly onEdit?: () => void;
  readonly onClose: () => void;
}) {
  const { environmentId, projectId, bot } = props;
  const m = useMessages();
  const selectDetail = useSelectWorkspaceDetail();
  const { presentation } = useEnvironmentPresentation(environmentId);
  const scratchRoot = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.scratchWorkspaceRoot,
  );
  const threads = useAtomValue(environmentThreadShells.threadShellsAtom);
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const hasWorkspaces = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.botWorkspaces === true,
  );
  const [override, setOverride] = useState<ProjectId | null>(null);
  const { project, missing } = resolveBotWorkspace({
    environmentId,
    projects: hasWorkspaces
      ? availableBotWorkspaces(projects, environmentId, scratchRoot)
      : projects,
    currentProjectId: projectId,
    defaultProjectId: hasWorkspaces ? (override ?? bot.defaultProjectId) : null,
  });
  const projectName = (id: ProjectId) => {
    const entry = projects.find((candidate) => candidate.id === id);
    return entry && !isScratchProject(entry, scratchRoot) ? entry.title : m(msg("No project"));
  };
  const { home, chats, items } = botChats(
    threads.filter((thread) => thread.environmentId === environmentId),
    bot.id,
  );
  const draftsReady = useAtomValue(composerDraftsLoadedAtom);
  const homeDraft = useAtomValue(botHomeDraftAtom({ environmentId, botId: bot.id }));
  const [showItems, setShowItems] = useState(false);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A dismissed sheet must cancel the host request before it can navigate.
  useEffect(() => () => request.current?.abort(), []);
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });
  const open = (thread: EnvironmentThreadShell) => {
    props.onClose();
    selectDetail({ name: "Thread", params: { environmentId, threadId: thread.id } });
  };
  const start = (target: ProjectId, botChat: BotChatKind) => {
    const draftId = createNewTaskDraft({ environmentId, projectId: target });
    updateComposerDraftSettings(draftId, {
      botSelection: { botId: bot.id, botRevision: bot.revision, botChat },
    });
    props.onClose();
    selectDetail({
      name: "Thread",
      params: { draft: { environmentId, projectId: target, draftId } },
    });
  };
  const openHome = async () => {
    if (request.current) return;
    if (home) return open(home);
    if (homeDraft) {
      props.onClose();
      selectDetail({ name: "Thread", params: { draft: homeDraft } });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setOpening(true);
    setFailed(false);
    const result = await openScratch({ environmentId, input: {} }, { signal: controller.signal });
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
      <View className="flex-row items-center justify-between">
        <Chip
          label={m(msg("Bots"))}
          icon="chevron.left"
          disabled={opening}
          onPress={props.onBack}
        />
        {props.onEdit ? (
          <Chip label={m(msg("Edit"))} disabled={opening} onPress={props.onEdit} />
        ) : null}
      </View>
      <View className="items-center gap-1">
        <Text className="text-3xl">{bot.avatar}</Text>
        <Text className="text-xl font-t3-medium" numberOfLines={1}>
          {bot.name}
        </Text>
        <Text className="text-sm text-foreground-muted" numberOfLines={1}>
          {presentation?.entry.target.label}
        </Text>
      </View>
      <Button
        label={m(msg("Home chat"))}
        tone="primary"
        fullWidth
        loading={opening}
        disabled={!home && (!draftsReady || (!homeDraft && !scratchRoot))}
        onPress={() => void openHome()}
      />
      {failed ? (
        <Text className="text-sm text-danger-foreground" accessibilityRole="alert">
          {m(msg("Could not start without a project"))}
        </Text>
      ) : null}
      {hasWorkspaces ? (
        <BotFolderPicker
          mode="once"
          environmentId={environmentId}
          value={project?.id ?? null}
          missing={missing}
          disabled={opening}
          onBusy={setOpening}
          onChoose={setOverride}
        />
      ) : null}
      {project ? (
        <Button
          label={m(msg`New chat · ${{ project: projectName(project.id) }}`)}
          icon="plus"
          fullWidth
          disabled={opening}
          onPress={() => start(project.id, "chat")}
        />
      ) : null}
      <View className="flex-row items-center gap-2">
        <Chip label={m(msg("Chats"))} selected={!showItems} onPress={() => setShowItems(false)} />
        <Chip label={m(msg("Items"))} selected={showItems} onPress={() => setShowItems(true)} />
      </View>
      {sections.every(({ rows }) => rows.length === 0) ? (
        <Text className="text-sm text-foreground-muted">
          {showItems ? m(msg("No items yet")) : m(msg("No chats yet"))}
        </Text>
      ) : null}
      {sections.map(({ label, rows }) =>
        rows.length > 0 ? (
          <View className="gap-1" key={label}>
            <Text className="text-sm font-t3-medium text-foreground-muted">{label}</Text>
            {rows.map((thread) => (
              <Pressable
                key={thread.id}
                accessibilityRole="button"
                onPress={() => open(thread)}
                className="min-h-12 justify-center gap-1 py-2 active:opacity-60"
              >
                <Text className="text-base font-t3-medium" numberOfLines={1}>
                  {thread.title}
                </Text>
                <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                  {projectName(thread.projectId)}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null,
      )}
    </>
  );
}
