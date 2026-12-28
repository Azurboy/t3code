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
  const { presentation } = useEnvironmentPresentation(environmentId);
  const projects = useProjects();
  const create = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });

  const canAdd = permitted && canCreateProjectInEnvironment(presentation?.connection.phase);
  const [expanded, setExpanded] = useState(props.inline === true);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A dismissed picker must not apply a late response to a different Bot.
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
      const response = await openScratch(
        { environmentId, input: {} },
        { signal: controller.signal },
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
    onChoose(project.id);
  };
  const search = (text: string) => {
    setQuery(text);
    setError(null);
  };
  const row = (project: EnvironmentProject) => (
    <Pressable
      key={project.id}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      className="min-h-12 flex-row items-center gap-2 px-3 py-2 active:opacity-60"
      disabled={disabled}
      onPress={() => onChoose(project.id)}
    >
      <SymbolView name="folder" size={18} tintColorClassName="text-foreground-muted" />
      <View className="flex-1 gap-0.5">
        <Text className="text-base font-t3-medium" numberOfLines={1}>
          {project.title}
        </Text>
        <Text className="text-sm text-foreground-muted">{project.workspaceRoot}</Text>
      </View>
    </Pressable>
  );
  return (
    <View className="gap-2">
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
        <View className="gap-1">
          <Text className="text-sm text-foreground-muted">{m(msg("Choose a project"))}</Text>
          <TextInput
            value={query}
            onChangeText={search}
            editable={!disabled}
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
              disabled={disabled}
              onPress={() => void openFolder("add")}
            />
          ) : null}
          {error ? (
            <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
              {error}
            </Text>
          ) : null}
          {showScratch ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: disabled || !canAdd }}
              className="min-h-12 flex-row items-center gap-2 px-3 py-2 active:opacity-60"
              disabled={disabled || !canAdd}
              onPress={() => void openFolder("scratch")}
            >
              <SymbolView name="text.bubble" size={18} tintColorClassName="text-foreground-muted" />
              <Text className="text-base font-t3-medium">{noProject}</Text>
            </Pressable>
          ) : null}
          {filtered.map(row)}
          {!filtered.length && !add && !showScratch ? (
            <Text className="text-sm text-foreground-muted">{m(msg("No projects available"))}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
