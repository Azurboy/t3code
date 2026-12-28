import { botProjectLabels } from "@t3tools/client-runtime/bots";
import { useAtomValue } from "@effect/atom-react";
import { botChats, botActivityRequest, recentBotActivity } from "@t3tools/client-runtime/bot-chats";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotProfile, ThreadBot } from "@t3tools/contracts/bots";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  FolderIcon,
  MessageSquareDashedIcon,
  SquarePenIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CirclePauseIcon,
  Clock3Icon,
  ListChecksIcon,
} from "lucide-react";
import { useState } from "react";

import { type BotChatDraft, type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useNowMinute } from "~/hooks/useNowMinute";
import { moveDraftToProject } from "~/lib/moveDraftToProject";
import { useEnvironmentScope } from "~/state/session";
import { orchestrationEnvironment } from "~/state/orchestration";
import { serverEnvironment } from "~/state/server";
import { BotAvatar } from "../BotAvatar";
import { BotWorkspacePicker, useBotWorkspaces } from "../BotWorkspacePicker";
import { toastManager } from "../ui/toast";
import { cn } from "~/lib/utils";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";

interface BotChatProps {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  bot: ThreadBot;
}

function useStartBotChat(environmentId: EnvironmentId, botId: string) {
  const gt = useGT();
  const newThread = useNewThreadHandler();
  return (project: EnvironmentProject) => {
    if (project.environmentId !== environmentId) return;
    const failure = () =>
      toastManager.add({ type: "error", title: gt`Could not open this bot chat.` });
    void newThread(scopeProjectRef(environmentId, project.id), {
      botChat: { environmentId, id: botId, kind: "chat" },
    }).then((created) => {
      if (!created) failure();
    }, failure);
  };
}

function NewBotChat({
  environmentId,
  profile,
}: {
  environmentId: EnvironmentId;
  profile: BotProfile;
}) {
  const gt = useGT();
  const workspaces = useBotWorkspaces(environmentId);
  const canStart = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const start = useStartBotChat(environmentId, profile.id);
  if (!workspaces.enabled || !canStart) return null;
  return (
    <BotWorkspacePicker workspaces={workspaces} onSelect={start}>
      <Button
        type="button"
        variant="ghost-muted"
        size="compact"
        aria-label={gt`Choose a working folder for a new chat`}
        title={gt`Choose a working folder for a new chat`}
      >
        <SquarePenIcon aria-hidden />
        <span className="hidden sm:inline">
          <T>New chat</T>
        </span>
        <ChevronDownIcon aria-hidden />
      </Button>
    </BotWorkspacePicker>
  );
}

export function BotDraftWorkspace({
  draftId,
  bot,
  profile,
  project,
}: {
  draftId: DraftId;
  bot: BotChatDraft;
  profile: BotProfile | undefined;
  project: EnvironmentProject | null;
}) {
  const gt = useGT();
  const workspaces = useBotWorkspaces(bot.environmentId);
  const start = useStartBotChat(bot.environmentId, bot.id);
  const current = workspaces.projects.find((entry) => entry.id === project?.id);
  const noProject = project && project.id === workspaces.scratchId;
  const choose = (next: EnvironmentProject) => {
    const session = useComposerDraftStore.getState().getDraftSession(draftId);
    if (
      !session ||
      session.promotedTo ||
      session.botChat?.id !== bot.id ||
      session.botChat.kind !== "chat" ||
      session.environmentId !== next.environmentId ||
      (project && session.projectId !== project.id) ||
      session.projectId === next.id
    )
      return;
    if (!moveDraftToProject(draftId, next)) start(next);
  };
  return (
    <div className="flex min-w-0 flex-col items-center gap-2">
      <h1 className="max-w-full truncate text-center text-2xl font-normal tracking-tight sm:text-3xl">
        {profile ? (
          <>
            <BotAvatar bot={profile} /> <bdi>{profile.name}</bdi>
          </>
        ) : (
          gt`Bot unavailable`
        )}
      </h1>
      <BotWorkspacePicker
        key={draftId}
        workspaces={workspaces}
        selectedId={project?.id}
        onSelect={choose}
      >
        <Button
          type="button"
          variant="outline"
          size="sm-pill"
          className="max-w-full"
          aria-label={gt`Change working folder for this chat`}
        >
          {noProject ? <MessageSquareDashedIcon aria-hidden /> : <FolderIcon aria-hidden />}
          <bdi className="min-w-0 truncate">
            {noProject ? gt`No project` : (current?.title ?? gt`Choose a folder`)}
          </bdi>
          <ChevronDownIcon aria-hidden />
        </Button>
      </BotWorkspacePicker>
      {current ? (
        <bdi
          dir="ltr"
          className="line-clamp-2 max-w-full break-all text-center text-xs text-muted-foreground"
        >
          {current.workspaceRoot}
        </bdi>
      ) : null}
    </div>
  );
}

export function BotChatBar({
  profile,
  sheet,
  expanded,
  onToggle,
  ...chat
}: BotChatProps & {
  profile: BotProfile | undefined;
  sheet: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 pb-1.5 text-sm sm:px-5">
      {profile ? (
        <>
          <BotAvatar bot={profile} className="max-w-6 truncate" />
          <bdi className="truncate font-medium">{profile.name}</bdi>
        </>
      ) : (
        <span className="truncate text-warning-foreground">
          <T>Bot unavailable</T>
        </span>
      )}
      <span className="shrink-0 text-xs text-muted-foreground">
        {chat.bot.kind === "home" ? gt`Home chat` : chat.bot.kind === "task" ? gt`Task` : gt`Chat`}
      </span>
      <span className="flex-1" />
      {chat.bot.kind !== "task" && profile ? (
        <NewBotChat environmentId={chat.environmentId} profile={profile} />
      ) : null}
      <Button
        size="compact"
        variant="ghost-muted"
        aria-expanded={sheet ? open : expanded}
        onClick={() => (sheet ? setOpen(true) : onToggle())}
      >
        <ListChecksIcon aria-hidden />
        <T>Items</T>
      </Button>
      {sheet ? (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetPopup side="bottom">
            <SheetHeader>
              <SheetTitle>
                <T>Items</T>
              </SheetTitle>
            </SheetHeader>
            <BotItems {...chat} onChoose={() => setOpen(false)} />
          </SheetPopup>
        </Sheet>
      ) : null}
    </div>
  );
}

export function BotRecentActivity({ home }: { home: ScopedThreadRef }) {
  const gt = useGT();
  const response = useAtomValue(orchestrationEnvironment.threadSearch(botActivityRequest(home)));
  const minute = useNowMinute();
  const [expanded, setExpanded] = useState(false);
  const activity = recentBotActivity(response, home.threadId, Date.parse(`${minute}:00Z`));
  if (activity.length === 0) return null;
  const label = gt`Activity`;
  return (
    <div
      role="group"
      aria-label={label}
      className="flex shrink-0 items-start gap-2 border-b border-border/60 px-3 py-1 text-xs sm:px-5"
    >
      {activity.length > 1 ? (
        <Button
          variant="ghost-muted"
          size="compact"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {label}
          <span className="tabular-nums">{activity.length}</span>
          <ChevronDownIcon aria-hidden className={expanded ? "rotate-180" : undefined} />
        </Button>
      ) : (
        <span className="flex h-7 shrink-0 items-center gap-1 text-muted-foreground">
          <Clock3Icon aria-hidden className="size-3.5" />
          {label}
        </span>
      )}
      <div className="max-h-44 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        {(expanded ? activity : activity.slice(0, 1)).map((row) => (
          <Link
            key={row.threadId}
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams(scopeThreadRef(home.environmentId, row.threadId))}
            title={row.question}
            className="flex h-7 items-center gap-2 rounded-md px-1.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <bdi className="max-w-1/2 truncate">{row.title || row.question}</bdi>
            {row.answer ? (
              <bdi className="min-w-0 flex-1 truncate text-muted-foreground">{row.answer}</bdi>
            ) : null}
          </Link>
        ))}
      </div>
    </div>
  );
}

type ItemGroup = keyof ReturnType<typeof botChats>["items"];

const itemIcons = {
  needsYou: CircleAlertIcon,
  blocked: CirclePauseIcon,
  inProgress: CircleDashedIcon,
  recent: Clock3Icon,
  closed: CircleCheckIcon,
};

// As in Orca's Items list, keep attention first, show five per section and fold closed work.
function BotItemSection({
  group,
  label,
  rows,
  projectNames,
  currentId,
  onOpen,
}: {
  group: ItemGroup;
  label: string;
  rows: readonly EnvironmentThreadShell[];
  projectNames: ReadonlyMap<string, string>;
  currentId: ThreadId;
  onOpen: (row: EnvironmentThreadShell) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(group !== "closed");
  const [showAll, setShowAll] = useState(false);
  const Icon = itemIcons[group];
  if (!rows.length) return null;
  return (
    <section>
      <CollapsibleSectionHeader
        variant="panel"
        expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        accessory={<span className="tabular-nums">{rows.length}</span>}
      >
        {label}
      </CollapsibleSectionHeader>
      {expanded ? (
        <>
          {(showAll ? rows : rows.slice(0, 5)).map((row) => (
            <button
              type="button"
              key={row.id}
              className={cn(
                "flex w-full items-start gap-2 rounded-md px-2 py-2 text-start text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                row.id === currentId && "bg-muted",
              )}
              aria-current={row.id === currentId ? "page" : undefined}
              onClick={() => onOpen(row)}
            >
              <Icon
                aria-hidden
                className={cn(
                  "mt-0.5 size-4 shrink-0",
                  group === "needsYou" || group === "blocked"
                    ? "text-warning-foreground"
                    : group === "inProgress"
                      ? "text-primary"
                      : "text-muted-foreground",
                )}
              />
              <span className="min-w-0">
                <bdi className="line-clamp-2 break-words">{row.title}</bdi>
                <bdi className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {projectNames.get(row.projectId) ?? gt`Unavailable project`}
                </bdi>
              </span>
            </button>
          ))}
          {rows.length > 5 ? (
            <Button size="compact" variant="ghost-muted" onClick={() => setShowAll(!showAll)}>
              {showAll ? gt`Show fewer` : gt`Show more`}
            </Button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export function BotItems({
  environmentId,
  bot,
  threadId,
  onChoose,
}: BotChatProps & { onChoose?: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const threads = useQuietThreadShells();
  const projects = useProjects();
  const scratchRoot = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.scratchWorkspaceRoot,
  );
  const projectNames = botProjectLabels(
    projects.filter((p) => p.environmentId === environmentId),
    {
      root: scratchRoot,
      label: gt`No project`,
    },
  );
  const { items } = botChats(
    threads.filter((row) => row.environmentId === environmentId),
    bot.id,
  );
  const groups: [ItemGroup, string][] = [
    ["needsYou", gt`Needs you`],
    ["blocked", gt`Blocked`],
    ["inProgress", gt`In progress`],
    ["recent", gt`Recent`],
    ["closed", gt`Closed`],
  ];
  const open = (row: EnvironmentThreadShell) => {
    onChoose?.();
    if (row.id !== threadId) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, row.id)),
      });
    }
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
      {groups.some(([group]) => items[group].length > 0) ? (
        groups.map(([group, label]) => (
          <BotItemSection
            key={group}
            group={group}
            label={label}
            rows={items[group]}
            projectNames={projectNames}
            currentId={threadId}
            onOpen={open}
          />
        ))
      ) : (
        <p className="px-2 py-6 text-center text-xs text-muted-foreground">
          <T>Chats and tasks for this bot will appear here.</T>
        </p>
      )}
    </div>
  );
}
