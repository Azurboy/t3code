import { botChats } from "@t3tools/client-runtime/bot-chats";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BotProfile, ThreadBot } from "@t3tools/contracts/bots";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CirclePauseIcon,
  Clock3Icon,
  ListChecksIcon,
} from "lucide-react";
import { useState } from "react";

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
          <span aria-hidden className="max-w-6 shrink-0 truncate">
            {profile.avatar}
          </span>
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
                  {projectNames.get(row.projectId)}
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
  const projectNames = new Map(
    projects
      .filter((project) => project.environmentId === environmentId)
      .map((project) => [project.id, project.title]),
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
