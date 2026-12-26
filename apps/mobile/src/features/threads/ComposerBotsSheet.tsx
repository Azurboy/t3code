import { useProjects } from "../../state/entities";
import { BotFolderPicker } from "./BotFolderPicker";
import { BotHome } from "./BotHome";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { uuidv4 } from "../../lib/uuid";
import {
  botMemoryPrefix,
  botDraft,
  resolveBotWorkspace,
  botDraftError,
  botProfilesPatch,
  botTemplates,
  removeBot,
  saveBot,
  type BotDraft,
} from "@t3tools/client-runtime/bots";
import { BOT_LIMITS, type BotProfile } from "@t3tools/contracts/bots";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { msg, useLocale, useMessages } from "gt-react-native";
import { Fragment, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

export function ComposerBotsSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly homeId: string | undefined;
  readonly selectedId: string | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly onPick: (bot?: BotProfile) => void;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const profiles =
    useAtomValue(
      serverEnvironment.configValueAtom(props.environmentId),
      (config) => config?.settings.botProfiles,
    ) ?? [];
  const hasChats = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => config?.botChats === true,
  );
  const hasWorkspaces = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => config?.botWorkspaces === true,
  );
  const [homeId, setHomeId] = useState<string | null>(props.homeId ?? null);
  const homeBot = hasChats && homeId ? profiles.find((bot) => bot.id === homeId) : null;
  const writable = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(props.environmentId),
  );
  const write = useAtomCommand(serverEnvironment.updateSettings, {
    label: "save bots",
    reportFailure: false,
  });
  const locale = useLocale();
  const [editor, setEditor] = useState<{ draft: BotDraft; existing?: BotProfile } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editing = editor?.existing;
  const problem = editor ? botDraftError(profiles, editor.draft, editing) : null;
  const warning =
    problem === "duplicate"
      ? m(msg("A Bot already has this name."))
      : problem === "limit"
        ? m(msg("Check the field lengths and number of skills."))
        : problem === "conflict"
          ? m(msg("Bot changed or unavailable. Select it again or remove it."))
          : null;
  const openEditor = (draft: BotDraft, existing?: BotProfile) => {
    setError(null);
    setEditor(existing ? { draft, existing } : { draft });
  };
  const update = <Key extends keyof BotDraft>(field: Key, value: BotDraft[Key]) => {
    setError(null);
    setEditor((current) => current && { ...current, draft: { ...current.draft, [field]: value } });
  };
  const projects = useProjects();
  const { project: ruleProject, missing } = resolveBotWorkspace({
    environmentId: props.environmentId,
    projects,
    defaultProjectId: hasWorkspaces ? editor?.draft.defaultProjectId : null,
    currentProjectId: props.projectId,
  });
  const missingFolder = hasWorkspaces && missing;
  const ruleProjectId = ruleProject?.id;
  const fields = [
    { key: "name", label: m(msg("Name")), limit: BOT_LIMITS.name },
    { key: "avatar", label: m(msg("Avatar")), limit: BOT_LIMITS.avatar },
    { key: "prompt", label: m(msg("Instructions")), limit: BOT_LIMITS.prompt },
    {
      key: "skills",
      label: m(msg("Skill names, separated by commas")),
      limit: BOT_LIMITS.skills * (BOT_LIMITS.skill + 1),
    },
    { key: "memory", label: m(msg("Memory across projects")), limit: BOT_LIMITS.memory },
  ] as const;
  const inFlight = useRef(false);
  const submit = async (remove: boolean) => {
    if (!editor || inFlight.current || !writable || saving || (!remove && missingFolder)) return;
    inFlight.current = true;
    setSaving(true);
    setError(null);
    const outcome = await settlePromise(async () => {
      const next =
        remove && editing
          ? removeBot(profiles, editing)
          : saveBot(profiles, editor.draft, editing, uuidv4);
      const result = await write({
        environmentId: props.environmentId,
        input: { patch: botProfilesPatch(profiles, next) },
      });
      return result._tag === "Success" ? next : null;
    });
    setSaving(false);
    inFlight.current = false;
    if (outcome._tag !== "Success" || !outcome.value) {
      setError(m(msg("Couldn't save Bots. Try again.")));
      return;
    }
    const next = outcome.value;
    if (remove) {
      if (props.selectedId === editing?.id) props.onPick();
      setEditor(null);
    } else {
      const saved = next.find((bot) =>
        editing ? bot.id === editing.id : !profiles.some((prev) => prev.id === bot.id),
      );
      if (saved && hasWorkspaces) {
        if (props.selectedId === saved.id) props.onPick(saved);
        setHomeId(saved.id);
        setEditor(null);
      } else {
        if (saved) props.onPick(saved);
        props.onClose();
      }
    }
  };
  return (
    <Sheet
      title={editor ? (editing ? m(msg("Edit Bot")) : m(msg("New Bot"))) : m(msg("Bots"))}
      onClose={props.onClose}
      dismissDisabled={saving}
    >
      <ScrollView
        key={editor ? "edit" : (homeBot?.id ?? "list")}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pt-2 pb-8"
      >
        {editor ? (
          <>
            {fields.map((field) => (
              <Fragment key={field.key}>
                <View className="gap-1.5">
                  <Text className="font-t3-medium text-sm text-foreground-muted">
                    {field.label}
                  </Text>
                  <TextInput
                    accessibilityLabel={field.label}
                    editable={!saving}
                    value={editor.draft[field.key]}
                    onChangeText={(value) => update(field.key, value)}
                    multiline={field.key === "prompt" || field.key === "memory"}
                    maxLength={field.limit}
                    className={
                      field.key === "prompt" || field.key === "memory" ? "min-h-24" : undefined
                    }
                    autoCorrect={false}
                    autoCapitalize="none"
                  />
                </View>
                {field.key === "avatar" && hasWorkspaces ? (
                  <BotFolderPicker
                    mode="default"
                    environmentId={props.environmentId}
                    value={editor.draft.defaultProjectId}
                    disabled={saving}
                    onBusy={setSaving}
                    onChoose={(id) => update("defaultProjectId", id)}
                  />
                ) : null}
              </Fragment>
            ))}
            {ruleProjectId ? (
              <View className="flex-row">
                <Chip
                  label={
                    ruleProject
                      ? m(msg`Add a rule for ${{ project: ruleProject.title }}`)
                      : m(msg("Add a rule for this project"))
                  }
                  icon="plus"
                  disabled={saving}
                  onPress={() => {
                    if (ruleProjectId)
                      update(
                        "memory",
                        editor.draft.memory +
                          (editor.draft.memory ? "\n" : "") +
                          botMemoryPrefix(ruleProjectId),
                      );
                  }}
                />
              </View>
            ) : null}
            <Text className="text-sm text-foreground-muted">
              {m(msg("Unmarked rules apply across projects. Never include secrets."))}
            </Text>
            {error || warning ? (
              <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
                {error ?? warning}
              </Text>
            ) : null}
            <Button
              label={hasWorkspaces ? m(msg("Save")) : m(msg("Save and use"))}
              tone="primary"
              fullWidth
              loading={saving}
              disabled={problem !== null || missingFolder || !writable}
              onPress={() => void submit(false)}
            />
            <Button
              label={m(msg("Cancel"))}
              tone="text"
              fullWidth
              disabled={saving}
              onPress={() => setEditor(null)}
            />
            {editing ? (
              <Button
                label={m(msg("Delete Bot"))}
                tone="danger"
                fullWidth
                disabled={saving || !writable}
                onPress={() =>
                  Dialog.confirm({
                    title: m(msg`Delete ${{ name: editing.name }}?`),
                    message: m(
                      msg("This removes its instructions, skills and memory from this computer."),
                    ),
                    confirmText: m(msg("Delete")),
                    destructive: true,
                    onConfirm: () => void submit(true),
                  })
                }
              />
            ) : null}
          </>
        ) : homeBot ? (
          <BotHome
            environmentId={props.environmentId}
            projectId={props.projectId}
            bot={homeBot}
            onBack={() => setHomeId(null)}
            {...(writable ? { onEdit: () => openEditor(botDraft(homeBot), homeBot) } : {})}
            onClose={props.onClose}
          />
        ) : (
          <>
            <Text className="text-sm text-foreground-muted">
              {m(msg("Choose a Bot for your next message. You can also type @ in the composer."))}
            </Text>
            {profiles.map((bot) => (
              <View key={bot.id} className="flex-row items-center gap-2">
                <Pressable
                  className="min-h-12 min-w-0 flex-1 flex-row items-center gap-3 active:opacity-60"
                  accessibilityRole="button"
                  accessibilityState={{ selected: props.selectedId === bot.id }}
                  onPress={() => {
                    props.onPick(bot);
                    props.onClose();
                  }}
                >
                  <Text className="max-w-12 text-2xl" numberOfLines={1}>
                    {bot.avatar}
                  </Text>
                  <View className="min-w-0 flex-1 gap-1">
                    <Text className="font-t3-medium text-base" numberOfLines={1}>
                      {bot.name}
                    </Text>
                    {bot.prompt ? (
                      <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                        {bot.prompt}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
                {hasChats ? (
                  <Chip label={m(msg("Home"))} onPress={() => setHomeId(bot.id)} />
                ) : writable ? (
                  <Chip label={m(msg("Edit"))} onPress={() => openEditor(botDraft(bot), bot)} />
                ) : null}
              </View>
            ))}
            {writable ? (
              <>
                <Button
                  label={m(msg("New Bot"))}
                  icon="plus"
                  tone="primary"
                  fullWidth
                  onPress={() => openEditor(botDraft())}
                />
                <Text className="text-sm text-foreground-muted">
                  {m(msg("Start from a template"))}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  {botTemplates(locale).map((template) => (
                    <Chip
                      key={template.name}
                      label={`${template.avatar} ${template.name}`}
                      onPress={() => openEditor(template)}
                    />
                  ))}
                </View>
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </Sheet>
  );
}
