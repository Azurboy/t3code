import { useAtomValue } from "@effect/atom-react";
import {
  availableBotWorkspaces,
  matchBotWorkspaces,
  matchesBotNoProject,
  resolveBotFolderPath,
} from "@t3tools/client-runtime/bots";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { getAddProjectInitialQuery } from "@t3tools/client-runtime/operations/projects";
import {
  inferProjectTitleFromPath,
  isScratchProject,
} from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, FolderIcon, FolderPlusIcon, MessageSquareDashedIcon } from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";

import { useScratchProject } from "~/hooks/useScratchProject";
import { newProjectId } from "~/lib/utils";
import { useProjects, waitForProject } from "~/state/entities";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { getEnvironmentBrowsePlatform } from "./CommandPalette.logic";
import { FolderBrowserDialog } from "./FolderBrowserDialog";
import { Button } from "./ui/button";
import {
  Combobox,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "./ui/combobox";

export function useBotWorkspaces(environmentId: EnvironmentId) {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const projects = useProjects();
  const { openScratchProject, scratchWorkspaceRootFor } = useScratchProject();
  const enabled = config?.botChats === true;
  return {
    environmentId,
    enabled,
    scratchId: projects.find(
      (project) =>
        project.environmentId === environmentId &&
        project.archivedAt == null &&
        isScratchProject(project, config?.scratchWorkspaceRoot),
    )?.id,
    openNoProject:
      scratchWorkspaceRootFor(environmentId) !== null
        ? () => openScratchProject(environmentId)
        : null,
    projects: enabled
      ? availableBotWorkspaces(projects, environmentId, config.scratchWorkspaceRoot)
      : [],
  };
}

// Project IDs are non-empty. No project works even before the host has a scratch ID.
const NO_PROJECT = "";

// Keep the picker on the Bot's machine, including when its project has copies elsewhere.
export function BotWorkspacePicker({
  workspaces,
  selectedId,
  onSelect,
  children,
}: {
  workspaces: ReturnType<typeof useBotWorkspaces>;
  selectedId?: ProjectId | null | undefined;
  onSelect: (project: EnvironmentProject) => void;
  children: ReactElement;
}) {
  const gt = useGT();
  const { environmentId, projects, openNoProject, scratchId } = workspaces;
  const canAdd = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [browse, setBrowse] = useState(false);
  const pending = useRef<symbol | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ignore a late host response after leaving this picker.
  useEffect(
    () => () => {
      pending.current = null;
    },
    [],
  );
  const noProject = gt`No project`;
  const showScratch = canAdd && openNoProject !== null && matchesBotNoProject(query, noProject);
  const matches = matchBotWorkspaces(projects, query);
  const ids = matches.map((project) => project.id);
  const items = showScratch ? [NO_PROJECT, ...ids] : ids;
  const select = (project: EnvironmentProject) => {
    setBrowse(false);
    setOpen(false);
    onSelect(project);
  };
  return (
    <>
      <Combobox
        modal
        items={items}
        filteredItems={items}
        filter={null}
        autoHighlight
        value={null}
        onValueChange={(id) => {
          if (id === NO_PROJECT && showScratch) {
            setOpen(false);
            if (selectedId && selectedId === scratchId) return;
            const request = Symbol();
            pending.current = request;
            void openNoProject().then((project) => {
              if (project && pending.current === request) select(project);
            });
            return;
          }
          const project = matches.find((candidate) => candidate.id === id);
          if (project) select(project);
        }}
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (nextOpen) {
            pending.current = null;
            setQuery("");
          }
        }}
      >
        <ComboboxTrigger render={children} />
        <ComboboxPopup align="start" className="w-80">
          <ComboboxSearchInput
            placeholder={gt`Search projects or paths`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <ComboboxList scrollAreaClassName="max-h-60">
            {showScratch ? (
              <ComboboxItem value={NO_PROJECT} index={0}>
                <MessageSquareDashedIcon aria-hidden />
                <span className="min-w-0 flex-1 truncate">{noProject}</span>
                {selectedId && selectedId === scratchId ? <CheckIcon aria-hidden /> : null}
              </ComboboxItem>
            ) : null}
            {matches.map((project, index) => (
              <ComboboxItem
                key={project.id}
                value={project.id}
                index={showScratch ? index + 1 : index}
              >
                <FolderIcon aria-hidden />
                <span className="min-w-0 flex-1">
                  <bdi className="block truncate">{project.title}</bdi>
                  <bdi className="block break-all text-xs text-muted-foreground" dir="ltr">
                    {project.workspaceRoot}
                  </bdi>
                </span>
                {project.id === selectedId ? <CheckIcon aria-hidden /> : null}
              </ComboboxItem>
            ))}
            {items.length === 0 ? (
              <p className="p-2 text-xs text-muted-foreground">
                <T>No projects found.</T>
              </p>
            ) : null}
          </ComboboxList>
          {canAdd ? (
            <div className="shrink-0 border-t p-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full justify-start"
                onClick={() => {
                  setOpen(false);
                  setBrowse(true);
                }}
              >
                <FolderPlusIcon aria-hidden />
                <T>Add folder</T>
              </Button>
            </div>
          ) : null}
        </ComboboxPopup>
      </Combobox>
      {browse && canAdd ? (
        <AddBotFolder
          environmentId={environmentId}
          onSelect={select}
          onClose={() => setBrowse(false)}
        />
      ) : null}
    </>
  );
}

function AddBotFolder({
  environmentId,
  onSelect,
  onClose,
}: {
  environmentId: EnvironmentId;
  onSelect: (project: EnvironmentProject) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const projects = useProjects();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const access = useFilesystemReadAccess(environmentId);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Closing a draft or changing hosts must cancel its pending folder selection.
  useEffect(() => () => pending.current?.abort(), []);
  const add = async (path: string) => {
    if (pending.current) return;
    const destination = resolveBotFolderPath({
      environmentId,
      projects,
      path,
      scratchRoot: config?.scratchWorkspaceRoot,
    });
    if (destination.kind === "existing") {
      const project = projects.find(
        (candidate) =>
          candidate.environmentId === environmentId && candidate.id === destination.projectId,
      );
      if (project) onSelect(project);
      return;
    }
    if (destination.kind === "unavailable") {
      setError(gt`Choose an available project folder on this machine.`);
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(null);
    const result = await createProject(
      {
        environmentId,
        input: {
          projectId: newProjectId(),
          title: inferProjectTitleFromPath(destination.workspaceRoot),
          workspaceRoot: destination.workspaceRoot,
          createWorkspaceRootIfMissing: false,
          defaultModelSelection: null,
        },
      },
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    if (result._tag === "Failure") {
      pending.current = null;
      setBusy(false);
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? gt`Failed to add project`,
      );
      return;
    }
    const project = await waitForProject(
      scopeProjectRef(environmentId, result.value.id),
      3000,
    ).catch(() => null);
    if (controller.signal.aborted) return;
    pending.current = null;
    setBusy(false);
    if (
      !project ||
      project.archivedAt != null ||
      isScratchProject(project, config?.scratchWorkspaceRoot)
    ) {
      setError(gt`Choose an available project folder on this machine.`);
      return;
    }
    onSelect(project);
  };
  return (
    <FolderBrowserDialog
      environmentId={environmentId}
      initialQuery={getAddProjectInitialQuery(config?.settings.addProjectBaseDirectory)}
      description={gt`Select an existing folder on this machine to add it as a T3 project.`}
      error={error}
      platform={getEnvironmentBrowsePlatform(config?.environment.platform.os)}
      canBrowse={access.canReadFiles}
      busy={busy}
      onAdd={(folder) => void add(folder.path)}
      onClose={() => {
        pending.current?.abort();
        onClose();
      }}
    />
  );
}
