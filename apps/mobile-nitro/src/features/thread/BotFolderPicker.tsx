import { useAtomValue } from "@effect/atom-react";
import {
  availableBotWorkspaces,
  matchBotWorkspaces,
  matchesBotNoProject,
  resolveBotFolderPath,
} from "@t3tools/client-runtime/bots";
import {
  buildProjectCreateCommand,
  canCreateProjectInEnvironment,
} from "@t3tools/client-runtime/operations/projects";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, ProjectId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isHostPath } from "@t3tools/shared/path";
import { useEffect, useRef, useState } from "react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { projectEnvironment, waitForProject } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  readEnvironmentScope,
  serverEnvironment,
  useEnvironmentScope,
} from "../../state/server.ts";
import { environmentProjects } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { FieldRow } from "../settings/controls.tsx";

export function BotFolderPicker(
  props: {
    readonly environmentId: EnvironmentId;
    readonly onChoose: (id: ProjectId) => void;
  } & (
    | { readonly inline: true }
    | {
        readonly inline?: false;
        readonly disabled: boolean;
        readonly onBusy: (pending: boolean) => void;
      }
  ),
) {
  const { environmentId, onChoose } = props;
  // A dismissed inline picker cancels its registration. A different Bot must not inherit that busy state.
  const [busy, setBusy] = useState(false);
  const disabled = props.inline ? busy : props.disabled;
  const onBusy = props.inline ? setBusy : props.onBusy;
  const m = useMessages();
  const scratchRoot = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.scratchWorkspaceRoot,
  );
  const permitted = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const projects = useAtomValue(environmentProjects.projectsAtom);

  const canAdd = permitted && canCreateProjectInEnvironment(presentation?.connection.phase);
  const [expanded, setExpanded] = useState(props.inline === true);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const choices = expanded ? availableBotWorkspaces(projects, environmentId, scratchRoot) : [];
  const filtered = matchBotWorkspaces(choices, query);
  const noProject = m(msg("No project"));
  const showScratch = !!scratchRoot && matchesBotNoProject(query, noProject);
  const add = canAdd && isHostPath(query.trim());
  const searchLabel = canAdd ? m(msg("Search or paste a folder path")) : m(msg("Search projects"));
  const toggle = () => {
    setExpanded(!expanded);
    setQuery("");
    setError(null);
  };
  const openFolder = async (kind: "add" | "scratch") => {
    if (
      pending.current ||
      !canAdd ||
      !(kind === "scratch" ? showScratch : add) ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const result =
      kind === "scratch"
        ? { kind }
        : resolveBotFolderPath({ environmentId, projects, path: query, scratchRoot });
    if (result.kind === "existing") return onChoose(result.projectId);
    if (result.kind === "unavailable") {
      setError(m(msg("Project unavailable")));
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    onBusy(true);
    setError(null);
    if (result.kind === "scratch") {
      const response = await runAtomCommand(
        appAtomRegistry,
        projectEnvironment.openScratch,
        { environmentId, input: {} },
        { signal: controller.signal, reportFailure: false },
      );
      if (controller.signal.aborted) return;
      pending.current = null;
      onBusy(false);
      if (response._tag === "Failure" || !isScratchProject(response.value, scratchRoot)) {
        setError(m(msg("Could not start without a project")));
        return;
      }
      if (readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
        onChoose(response.value.id);
      return;
    }
    const projectId = ProjectId.make(randomUUID());
    const input = {
      ...buildProjectCreateCommand({
        commandId: CommandId.make(randomUUID()),
        projectId,
        workspaceRoot: result.workspaceRoot,
      }),
      createWorkspaceRootIfMissing: false,
    };
    const response = await runAtomCommand(
      appAtomRegistry,
      projectEnvironment.create,
      { environmentId, input },
      { signal: controller.signal, reportFailure: false },
    );
    if (controller.signal.aborted) return;
    const project =
      response._tag === "Success"
        ? await waitForProject({ environmentId, projectId: response.value.id }, 15_000)
        : null;
    if (controller.signal.aborted) return;
    pending.current = null;
    onBusy(false);
    if (!project || project.archivedAt != null || isScratchProject(project, scratchRoot)) {
      setError(
        response._tag === "Success" ? m(msg("Project unavailable")) : m(msg("Project not added")),
      );
      return;
    }
    onChoose(project.id);
  };
  const search = (text: string) => {
    setQuery(text);
    setError(null);
  };
  const row = (project: EnvironmentProject) => (
    <GroupedRow
      key={project.id}
      icon="folder"
      title={project.title}
      subtitle={project.workspaceRoot}
      subtitleLines={0}
      disabled={disabled}
      onPress={() => onChoose(project.id)}
    />
  );
  return (
    <View layout={{ gap: 8 }}>
      {!props.inline ? (
        <Button
          label={m(msg("New chat"))}
          icon={expanded ? "chevron.up" : "plus"}
          fullWidth
          disabled={disabled}
          onPress={toggle}
        />
      ) : null}
      {expanded ? (
        <GroupedSection title={m(msg("Choose a project"))} problem={error ?? undefined} separated>
          <FieldRow
            defaultValue=""
            placeholder={searchLabel}
            verbatim
            disabled={disabled}
            onChange={search}
          />
          {add ? (
            <Button
              icon="plus"
              label={m(msg("Add project"))}
              disabled={disabled}
              onPress={() => void openFolder("add")}
            />
          ) : null}
          {showScratch ? (
            <GroupedRow
              icon="text.bubble"
              title={noProject}
              disabled={disabled || !canAdd}
              onPress={() => void openFolder("scratch")}
            />
          ) : null}
          {filtered.map(row)}
          {!filtered.length && !add && !showScratch ? (
            <GroupedRow title={m(msg("No projects available"))} disabled />
          ) : null}
        </GroupedSection>
      ) : null}
    </View>
  );
}
