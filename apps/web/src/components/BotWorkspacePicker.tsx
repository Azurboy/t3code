import { useAtomValue } from "@effect/atom-react";
import {
  availableBotWorkspaces,
  matchBotWorkspaces,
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
import { CheckIcon, FolderIcon, FolderPlusIcon } from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";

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
  const enabled = config?.botChats === true && config.botWorkspaces === true;
  return {
    enabled,
    projects: enabled
      ? availableBotWorkspaces(projects, environmentId, config.scratchWorkspaceRoot)
      : [],
  };
}

// Keep the picker on the Bot's machine, including when its project has copies elsewhere.
export function BotWorkspacePicker({
  environmentId,
  projects,
  selectedId,
  onSelect,
  onClear,
  children,
}: {
  environmentId: EnvironmentId;
  projects: readonly EnvironmentProject[];
  selectedId?: ProjectId | null | undefined;
  onSelect: (project: EnvironmentProject) => void;
  onClear?: () => void;
  children: ReactElement;
}) {
  const gt = useGT();
  const canAdd = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [browse, setBrowse] = useState(false);
  const matches = matchBotWorkspaces(projects, query);
  const ids = matches.map((project) => project.id);
  const select = (project: EnvironmentProject) => {
    setBrowse(false);
    setOpen(false);
    onSelect(project);
  };
  return (
    <>
      <Combobox
        modal
        items={ids}
        filteredItems={ids}
        filter={null}
        autoHighlight
        value={null}
        onValueChange={(id) => {
          const project = matches.find((candidate) => candidate.id === id);
          if (project) select(project);
        }}
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (nextOpen) setQuery("");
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
            {matches.map((project, index) => (
              <ComboboxItem key={project.id} value={project.id} index={index}>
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
            {matches.length === 0 ? (
              <p className="p-2 text-xs text-muted-foreground">
                <T>No projects found.</T>
              </p>
            ) : null}
          </ComboboxList>
          {canAdd || onClear ? (
            <div className="shrink-0 border-t p-1">
              {canAdd ? (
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
              ) : null}
              {onClear ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => {
                    setOpen(false);
                    onClear();
                  }}
                >
                  <T>Follow current project</T>
                </Button>
              ) : null}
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
