import { useAtomValue } from "@effect/atom-react";
import { botProjectLabels } from "@t3tools/client-runtime/bots";
import { botChats } from "@t3tools/client-runtime/bot-chats";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotProfile } from "@t3tools/contracts/bots";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { AtSignIcon, HouseIcon, MessagesSquareIcon, PlusIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";

import {
  type BotChatDraft,
  type ComposerThreadTarget,
  DraftId,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { attachSidebarTree } from "~/lib/sidebarTree";
import { cn } from "~/lib/utils";
import { useComposerHandleContext } from "~/composerHandleContext";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { BotWorkspacePicker, useBotWorkspaces } from "../BotWorkspacePicker";
import { BotEditor, useBotHostLabel } from "../BotEditor";
import { selectBot } from "../chat/botSelection";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { MiddleTruncate } from "../ui/middle-truncate";
import { toastManager } from "../ui/toast";
import { SidebarFolderRow } from "./SidebarFolderRow";

export function SidebarBots({
  environmentId,
  current,
  project,
  target,
  threads,
  onOpenThread,
  onOpenDraft,
  onChoose,
}: {
  environmentId: EnvironmentId;
  current: boolean;
  project: (ScopedProjectRef & { name: string }) | null;
  target: ComposerThreadTarget | null;
  threads: readonly EnvironmentThreadShell[];
  onOpenThread: (thread: ScopedThreadRef) => void;
  onOpenDraft: (draftId: DraftId) => void;
  onChoose: () => void;
}) {
  const gt = useGT();
  const hostLabel = useBotHostLabel(environmentId, true);
  const profiles = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) => settings?.botProfiles,
  );
  const workspaces = useBotWorkspaces(environmentId);
  const supportsChats = workspaces.enabled;
  const projectNames = botProjectLabels(workspaces.projects);
  const ruleProjectName = target && project ? projectNames.get(project.projectId) : undefined;
  const [expandedChats, setExpandedChats] = useState<Record<string, boolean>>({});
  const drafts = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const draftBot = typeof target === "string" ? drafts[target]?.botChat : undefined;
  const canEdit = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canAsk = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [showAll, setShowAll] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [editing, setEditing] = useState<"new" | BotProfile | null>(null);
  const composer = useComposerHandleContext();
  const newThread = useNewThreadHandler();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();
  // Another host can open its own chats, never attach a one-off Bot to the active composer.
  if (!profiles || (!current && !supportsChats)) return null;
  if (profiles.length === 0 && !canEdit) return null;
  // Keep the first Bot reachable on every connected host without repeating the empty-state row.
  const compactEmpty = profiles.length === 0 && hostLabel !== undefined;
  const hasScratch = scratchWorkspaceRootFor(environmentId) !== null;
  const canStart = canAsk && (project !== null || hasScratch);
  const botThreads = supportsChats
    ? threads.filter((thread) => thread.environmentId === environmentId && thread.bot)
    : [];
  // An unsent Home belongs to its host even if the scratch project is temporarily unavailable.
  const homeDrafts = new Map<string, DraftId>();
  if (supportsChats) {
    for (const [draftId, value] of Object.entries(drafts)) {
      if (
        !value.promotedTo &&
        value.environmentId === environmentId &&
        value.botChat?.environmentId === environmentId &&
        value.botChat.kind === "home"
      ) {
        homeDrafts.set(value.botChat.id, DraftId.make(draftId));
      }
    }
  }
  const currentThreadId = target && typeof target !== "string" ? target.threadId : null;
  const activeBot = draftBot ?? botThreads.find((thread) => thread.id === currentThreadId)?.bot;

  const ask = (bot: BotProfile, destination: ComposerThreadTarget) => {
    selectBot(destination, environmentId, bot);
    onChoose();
    composer?.current?.focusAtEnd();
  };
  const start = (
    bot: BotProfile,
    kind: BotChatDraft["kind"] | "once",
    destination?: ScopedProjectRef,
  ) => {
    if (opening) return;
    setOpening(true);
    const openChat = async () => {
      // A Home must never implicitly grant its bot the project that happens to be open.
      let ref: ScopedProjectRef | null = kind === "home" ? null : (destination ?? project);
      if (!ref && hasScratch) {
        const scratch = await openScratchProject(environmentId);
        if (!scratch) return;
        ref = scopeProjectRef(environmentId, scratch.id);
      }
      const opened =
        ref &&
        (await newThread(
          ref,
          kind === "once"
            ? undefined
            : {
                botChat: { environmentId, id: bot.id, kind },
              },
        ));
      if (!opened) {
        toastManager.add({ type: "warning", title: gt`Open a project to start a bot chat.` });
        return;
      }
      if (kind === "once") ask(bot, opened.draftId);
      else onChoose();
    };
    void openChat()
      .catch(() => {
        toastManager.add({ type: "error", title: gt`Could not open this bot chat.` });
      })
      .finally(() => setOpening(false));
  };
  return (
    <div ref={attachSidebarTree} role="group" aria-label={hostLabel} className="mb-1">
      <div className="flex items-center gap-1 pe-1">
        <CollapsibleSectionHeader
          expanded={compactEmpty ? undefined : expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <T>Bots</T>
          {hostLabel ? (
            <span className="ms-2 font-normal">
              <bdi>{hostLabel}</bdi>
            </span>
          ) : null}
        </CollapsibleSectionHeader>
        {canEdit ? (
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`New bot`}
            title={gt`New bot`}
            onClick={() => setEditing("new")}
          >
            <PlusIcon aria-hidden />
          </Button>
        ) : null}
      </div>
      {expanded && !compactEmpty ? (
        profiles.length === 0 ? (
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setEditing("new")}
          >
            <PlusIcon aria-hidden className="size-3.5" />
            <T>Create your first bot</T>
          </button>
        ) : (
          profiles.map((bot) => {
            const { home, chats, items } = botChats(botThreads, bot.id);
            const homeDraft = homeDrafts.get(bot.id);
            const selected = activeBot?.id === bot.id;
            const attention = items.needsYou.length + items.blocked.length;
            const activeHome = selected && activeBot.kind === "home";
            const canAskHere = canAsk && target !== null && !draftBot;
            const showChats = supportsChats && (expandedChats[bot.id] ?? selected);
            const toggle = () => {
              if (supportsChats) {
                setExpandedChats((current) => ({ ...current, [bot.id]: !showChats }));
              } else if (target) {
                ask(bot, target);
              } else {
                start(bot, "once");
              }
            };
            const openHome = () => {
              if (home) onOpenThread(scopeThreadRef(environmentId, home.id));
              else if (homeDraft) onOpenDraft(homeDraft);
              else if (hasScratch && canAsk) start(bot, "home");
            };
            const hasHome = home !== null || homeDraft !== undefined;
            const visible = showAll === bot.id ? chats : chats.slice(0, 5);
            // Keep a chat opened through Items or project history visible even when older.
            const active = chats.find((chat) => chat.id === currentThreadId);
            if (active && !visible.includes(active)) visible.push(active);
            const rowId = `bot:${environmentId}:${bot.id}`;
            const startLabel = gt`Start a chat with ${{ name: bot.name }}`;
            const startButton = (
              <Button
                variant="ghost-muted"
                size="icon-xs"
                data-sidebar-action-for={rowId}
                title={startLabel}
                aria-label={startLabel}
                disabled={opening}
                {...(!supportsChats ? { onClick: () => start(bot, "once") } : {})}
              >
                <PlusIcon aria-hidden />
              </Button>
            );
            return (
              <div key={bot.id}>
                <SidebarFolderRow
                  data-sidebar-row={rowId}
                  label={bot.name}
                  icon={
                    <span aria-hidden className="w-4 shrink-0 truncate text-center">
                      {bot.avatar}
                    </span>
                  }
                  expanded={supportsChats ? showChats : undefined}
                  aria-label={supportsChats ? bot.name : gt`Ask ${{ name: bot.name }}`}
                  aria-description={attention > 0 ? gt`Needs attention` : undefined}
                  disabled={!supportsChats && (target ? !canAskHere : !canStart || opening)}
                  onClick={toggle}
                  count={
                    attention > 0 ? (
                      <span className="text-warning-foreground">{attention}</span>
                    ) : null
                  }
                  hoverActions={
                    <>
                      {supportsChats && canAskHere && !selected ? (
                        <Button
                          variant="ghost-muted"
                          size="icon-xs"
                          data-sidebar-action-for={rowId}
                          title={gt`Ask ${{ name: bot.name }} on the next message`}
                          aria-label={gt`Ask ${{ name: bot.name }}`}
                          onClick={() => ask(bot, target)}
                        >
                          <AtSignIcon aria-hidden />
                        </Button>
                      ) : null}
                      {canEdit ? (
                        <Button
                          variant="ghost-muted"
                          size="icon-xs"
                          data-sidebar-action-for={rowId}
                          title={gt`Edit ${{ name: bot.name }}`}
                          aria-label={gt`Edit ${{ name: bot.name }}`}
                          onClick={() => setEditing(bot)}
                        >
                          <Settings2Icon aria-hidden />
                        </Button>
                      ) : null}
                    </>
                  }
                  action={
                    supportsChats && canAsk ? (
                      <BotWorkspacePicker
                        environmentId={environmentId}
                        projects={workspaces.projects}
                        onSelect={(selected) => {
                          setExpandedChats((current) => ({ ...current, [bot.id]: true }));
                          start(bot, "chat", scopeProjectRef(environmentId, selected.id));
                        }}
                      >
                        {startButton}
                      </BotWorkspacePicker>
                    ) : !supportsChats && canStart && target ? (
                      startButton
                    ) : null
                  }
                />
                {showChats ? (
                  <div
                    role="group"
                    aria-label={gt`Chats with ${{ name: bot.name }}`}
                    className="ms-2.5 border-s border-sidebar-border ps-2"
                  >
                    {hasHome || (hasScratch && canAsk) ? (
                      <button
                        type="button"
                        data-sidebar-row={`${rowId}:home`}
                        data-sidebar-parent={rowId}
                        aria-label={gt`Open ${{ name: bot.name }}’s home chat`}
                        aria-current={activeHome ? "page" : undefined}
                        disabled={!hasHome && opening}
                        onClick={openHome}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          activeHome && "bg-sidebar-row-active text-sidebar-foreground",
                        )}
                      >
                        <HouseIcon aria-hidden className="size-3.5 shrink-0" />
                        <span className="truncate">{home?.title || gt`Home chat`}</span>
                      </button>
                    ) : chats.length === 0 ? (
                      <div className="px-2 py-1.5 text-xs text-sidebar-muted-foreground">
                        <T>No threads yet</T>
                      </div>
                    ) : null}
                    {visible.map((chat) => (
                      <button
                        type="button"
                        key={chat.id}
                        data-sidebar-row={`${rowId}:chat:${chat.id}`}
                        data-sidebar-parent={rowId}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          chat.id === currentThreadId &&
                            "bg-sidebar-row-active text-sidebar-foreground",
                        )}
                        aria-current={chat.id === currentThreadId ? "page" : undefined}
                        onClick={() => onOpenThread(scopeThreadRef(environmentId, chat.id))}
                      >
                        {items.inProgress.includes(chat) ? (
                          <span
                            className="flex size-3.5 shrink-0 items-center justify-center"
                            role="img"
                            aria-label={gt`In progress`}
                          >
                            <span className="size-1.5 rounded-full bg-primary" />
                          </span>
                        ) : (
                          <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0" />
                        )}
                        <span className="min-w-0 text-start">
                          <bdi className="block truncate">{chat.title}</bdi>
                          <span className="block text-2xs text-sidebar-muted-foreground">
                            <MiddleTruncate
                              className="flex"
                              value={projectNames.get(chat.projectId) ?? gt`Unavailable project`}
                            />
                          </span>
                        </span>
                      </button>
                    ))}
                    {chats.length > 5 ? (
                      <Button
                        variant="ghost-muted"
                        size="compact"
                        data-sidebar-row={`${rowId}:more`}
                        data-sidebar-parent={rowId}
                        onClick={() => setShowAll(showAll === bot.id ? null : bot.id)}
                      >
                        {showAll === bot.id ? gt`Show fewer` : gt`Show all chats`}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })
        )
      ) : null}
      {editing ? (
        <BotEditor
          environmentId={environmentId}
          {...(editing === "new" ? {} : { bot: editing })}
          {...(project && ruleProjectName
            ? { project: { id: project.projectId, name: ruleProjectName } }
            : {})}
          onClose={() => {
            setExpanded(true);
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}
