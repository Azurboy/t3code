import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotProfile } from "@t3tools/contracts/bots";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { PlusIcon, Settings2Icon, SquarePenIcon } from "lucide-react";
import { useState } from "react";

import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useComposerHandleContext } from "~/composerHandleContext";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { BotEditor } from "../BotEditor";
import { selectBot } from "../chat/botSelection";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { toastManager } from "../ui/toast";

export function SidebarBots({
  environmentId,
  hostLabel,
  project,
  target,
  onChoose,
}: {
  environmentId: EnvironmentId;
  hostLabel: string | undefined;
  project: (ScopedProjectRef & { name: string }) | null;
  target: ComposerThreadTarget | null;
  onChoose: () => void;
}) {
  const gt = useGT();
  const profiles = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) => settings?.botProfiles,
  );
  const canEdit = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canAsk = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [expanded, setExpanded] = useState(true);
  const [editing, setEditing] = useState<"new" | BotProfile | null>(null);
  const composer = useComposerHandleContext();
  const newThread = useNewThreadHandler();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();
  if (!profiles || (!canEdit && profiles.length === 0)) return null;
  const canStart = canAsk && (project !== null || scratchWorkspaceRootFor(environmentId) !== null);
  const ask = async (bot: BotProfile, fresh: boolean) => {
    let destination = fresh ? null : target;
    if (!destination) {
      const scratch = project ? null : await openScratchProject(environmentId);
      const ref = project ?? (scratch && scopeProjectRef(environmentId, scratch.id));
      if (!ref) return;
      const opened = await newThread(ref);
      if (!opened) {
        toastManager.add({ type: "warning", title: gt`Open a project to start a bot chat.` });
        return;
      }
      destination = opened.draftId;
    }
    selectBot(destination, environmentId, bot);
    onChoose();
    composer?.current?.focusAtEnd();
  };
  return (
    <div className="mb-1">
      <div className="flex items-center gap-1 pe-1">
        <CollapsibleSectionHeader expanded={expanded} onClick={() => setExpanded(!expanded)}>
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
      {expanded ? (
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
          profiles.map((bot) => (
            <div
              key={bot.id}
              className="group/bot flex items-center gap-0.5 rounded-md pe-1 hover:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover"
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
                aria-label={gt`Ask ${{ name: bot.name }}`}
                disabled={target ? !canAsk : !canStart}
                onClick={() => void ask(bot, false)}
              >
                <span aria-hidden className="w-5 shrink-0 truncate text-center">
                  {bot.avatar}
                </span>
                <span className="truncate" dir="auto">
                  {bot.name}
                </span>
              </button>
              <div className="flex items-center gap-0.5 pointer-fine:opacity-0 pointer-fine:group-focus-within/bot:opacity-100 pointer-fine:group-hover/bot:opacity-100">
                {canStart && target ? (
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    title={gt`Start a chat with ${{ name: bot.name }}`}
                    aria-label={gt`Start a chat with ${{ name: bot.name }}`}
                    onClick={() => void ask(bot, true)}
                  >
                    <SquarePenIcon aria-hidden />
                  </Button>
                ) : null}
                {canEdit ? (
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    title={gt`Edit ${{ name: bot.name }}`}
                    aria-label={gt`Edit ${{ name: bot.name }}`}
                    onClick={() => setEditing(bot)}
                  >
                    <Settings2Icon aria-hidden />
                  </Button>
                ) : null}
              </div>
            </div>
          ))
        )
      ) : null}
      {editing ? (
        <BotEditor
          environmentId={environmentId}
          {...(editing === "new" ? {} : { bot: editing })}
          {...(project ? { project: { id: project.projectId, name: project.name } } : {})}
          onClose={() => {
            setExpanded(true);
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}
