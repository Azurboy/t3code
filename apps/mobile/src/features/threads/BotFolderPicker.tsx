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
import { msg, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SymbolView } from "../../components/ui/AppSymbol";
import { uuidv4 as randomUUID } from "../../lib/uuid";
import { useProjects, waitForProject } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentPresentation } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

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
  const { presentation } = useEnvironmentPresentation(environmentId);
  const projects = useProjects();
  const create = useAtomCommand(projectEnvironment.create, { reportFailure: false });

  const canAdd = permitted && canCreateProjectInEnvironment(presentation?.connection.phase);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A dismissed picker must not apply a late response to a different Bot.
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
    const response = await create({ environmentId, input }, { signal: controller.signal });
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
  const row = (project: EnvironmentProject | null) => {
    const selected = value === (project?.id ?? null);
    return (
      <Pressable
        key={project?.id ?? "current"}
        accessibilityRole="button"
        accessibilityState={{ selected, disabled: props.disabled }}
        className="min-h-12 flex-row items-center gap-2 px-3 py-2 active:opacity-60"
        disabled={props.disabled}
        onPress={() => choose(project?.id ?? null)}
      >
        <View className="flex-1 gap-0.5">
          <Text className="text-base font-t3-medium" numberOfLines={1}>
            {project?.title ?? fallback}
          </Text>
          {project ? (
            <Text className="text-sm text-foreground-muted">{project.workspaceRoot}</Text>
          ) : null}
        </View>
        {selected ? (
          <SymbolView name="checkmark" size={15} tintColorClassName="text-foreground" />
        ) : null}
      </Pressable>
    );
  };
  return (
    <View className="gap-2">
      <Text className="text-sm font-t3-medium text-foreground-muted">{title}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded, disabled: props.disabled }}
        className="min-h-12 flex-row items-center gap-3 rounded-xl bg-subtle px-3 py-2 active:opacity-60"
        disabled={props.disabled}
        onPress={toggle}
      >
        <SymbolView name="folder" size={18} tintColorClassName="text-foreground-muted" />
        <View className="flex-1 gap-0.5">
          <Text className={missing ? "text-danger-foreground" : "text-base font-t3-medium"}>
            {label}
          </Text>
          {path ? <Text className="text-sm text-foreground-muted">{path}</Text> : null}
        </View>
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={13}
          tintColorClassName="text-foreground-muted"
        />
      </Pressable>
      {help ? <Text className="text-sm text-foreground-muted">{help}</Text> : null}
      {expanded ? (
        <View className="gap-1">
          <TextInput
            value={query}
            onChangeText={search}
            editable={!props.disabled}
            placeholder={searchLabel}
            accessibilityLabel={searchLabel}
            autoCorrect={false}
            autoCapitalize="none"
            className="min-h-11 rounded-xl bg-subtle px-3 text-base"
          />
          {add ? (
            <Button
              icon="plus"
              label={m(msg("Add project"))}
              disabled={props.disabled}
              onPress={() => void addFolder()}
            />
          ) : null}
          {error ? (
            <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
              {error}
            </Text>
          ) : null}
          {mode === "default" && !query.trim() ? row(null) : null}
          {filtered.map(row)}
          {!filtered.length && !add ? (
            <Text className="text-sm text-foreground-muted">{m(msg("No projects available"))}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
