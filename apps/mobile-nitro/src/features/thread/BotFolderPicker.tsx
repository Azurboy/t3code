import { useAtomValue } from "@effect/atom-react";
import {
  availableBotWorkspaces,
  matchBotWorkspaces,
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

export function BotFolderPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly mode: "default" | "once";
  readonly value: ProjectId | null;
  readonly missing?: boolean;
  readonly disabled: boolean;
  readonly onChoose: (id: ProjectId | null) => void;
  readonly onBusy: (pending: boolean) => void;
}) {
  const { environmentId, mode, value, onChoose, onBusy } = props;
  const m = useMessages();
  const scratchRoot = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.scratchWorkspaceRoot,
  );
  const permitted = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const projects = useAtomValue(environmentProjects.projectsAtom);

  const canAdd = permitted && canCreateProjectInEnvironment(presentation?.connection.phase);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const choices = availableBotWorkspaces(projects, environmentId, scratchRoot);
  const current = choices.find((p) => p.id === value);
  const missing = props.missing || (value !== null && !current && mode === "default");
  const title =
    mode === "default" ? m(msg("Default working folder")) : m(msg("Folder for this chat"));
  const fallback =
    mode === "default" ? m(msg("Follow current project")) : m(msg("Choose a folder"));
  const label = missing
    ? m(msg("Folder unavailable"))
    : (current?.title ?? (value && mode === "once" ? m(msg("No project")) : fallback));
  const help =
    mode === "default"
      ? m(msg("Only for new chats. Home stays separate and @ uses the current thread’s folder."))
      : null;
  const path = current?.workspaceRoot;
  const filtered = matchBotWorkspaces(choices, query);
  const add = canAdd && isHostPath(query.trim());
  const searchLabel = canAdd ? m(msg("Search or paste a folder path")) : m(msg("Search projects"));
  const toggle = () => {
    setExpanded(!expanded);
    setQuery("");
    setError(null);
  };
  const choose = (id: ProjectId | null) => {
    onChoose(id);
    toggle();
  };
  const addFolder = async () => {
    if (
      pending.current ||
      !add ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const result = resolveBotFolderPath({ environmentId, projects, path: query, scratchRoot });
    if (result.kind === "existing") return choose(result.projectId);
    if (result.kind !== "add") {
      setError(m(msg("Project unavailable")));
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    onBusy(true);
    setError(null);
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
    choose(project.id);
  };
  const search = (text: string) => {
    setQuery(text);
    setError(null);
  };
  const row = (project: EnvironmentProject | null) => (
    <GroupedRow
      key={project?.id ?? "current"}
      icon={value === (project?.id ?? null) ? "checkmark" : "folder"}
      title={project?.title ?? fallback}
      {...(project ? { subtitle: project.workspaceRoot } : {})}
      subtitleLines={0}
      disabled={props.disabled}
      onPress={() => choose(project?.id ?? null)}
    />
  );
  return (
    <View layout={{ gap: 8 }}>
      <GroupedSection
        title={title}
        problem={error ?? undefined}
        {...(help ? { footer: help } : {})}
      >
        <GroupedRow
          icon="folder"
          title={label}
          {...(path ? { subtitle: path } : {})}
          subtitleLines={0}
          chevron
          disabled={props.disabled}
          onPress={toggle}
        />
      </GroupedSection>
      {expanded ? (
        <GroupedSection separated>
          <FieldRow
            defaultValue=""
            placeholder={searchLabel}
            verbatim
            disabled={props.disabled}
            onChange={search}
          />
          {add ? (
            <Button
              icon="plus"
              label={m(msg("Add project"))}
              disabled={props.disabled}
              onPress={() => void addFolder()}
            />
          ) : null}
          {mode === "default" && !query.trim() ? row(null) : null}
          {filtered.map(row)}
          {!filtered.length && !add ? (
            <GroupedRow title={m(msg("No projects available"))} disabled />
          ) : null}
        </GroupedSection>
      ) : null}
    </View>
  );
}
