import { useProjects } from "../../state/entities";
import { BotHome } from "./BotHome";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { pickBotAvatarPhoto } from "../../lib/botAvatarPhoto";
import { uuidv4 } from "../../lib/uuid";
import {
  botMemoryPrefix,
  botModelAvailable,
  botDraft,
  availableBotWorkspaces,
  botDraftError,
  botProfilesPatch,
  botTemplates,
  removeBot,
  removeBotGrowthTrait,
  saveBot,
  setBotGrowthEnabled,
  type BotDraft,
} from "@t3tools/client-runtime/bots";
import { BOT_LIMITS, type BotProfile } from "@t3tools/contracts/bots";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { msg, useLocale, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { BotAvatar } from "../../components/ui/BotAvatar";
import { BotAvatarField } from "./BotAvatarField";
import { BotModelPickerPage } from "./ThreadSettingsSheet";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { IconButton } from "../../components/ui/IconButton";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

type BotsSheetProps = {
  readonly environmentId: EnvironmentId;
  readonly homeId?: string | undefined;
  readonly selectedId?: string | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly onClose: () => void;
} & (
  | { readonly createOnly: true; readonly hostLabel: string | undefined; readonly onPick?: never }
  | { readonly createOnly?: false; readonly onPick: (bot?: BotProfile) => void }
);

export function ComposerBotsSheet(props: BotsSheetProps) {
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
  const supportsPhotos = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => config?.botAvatarImages === true,
  );
  const supportsGrowth = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => config?.botGrowth === true,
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
  const [editor, setEditor] = useState<{ draft: BotDraft; existing?: BotProfile } | null>(() =>
    props.createOnly ? { draft: botDraft() } : null,
  );
  const [pickingModel, setPickingModel] = useState(false);
  const modelConfig = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => (editor && config?.botModelDefaults ? config : null),
  );
  const agent = editor?.draft.defaultModelSelection ?? null;
  const modelUnavailable = !!modelConfig && !!agent && !botModelAvailable(modelConfig, agent);
  const invalidModelChange = modelUnavailable && agent !== editor?.existing?.defaultModelSelection;
  const models = buildModelOptions(modelConfig, agent, undefined, null);
  const picked =
    agent &&
    models.find(
      (model) =>
        model.selection.instanceId === agent.instanceId && model.selection.model === agent.model,
    );
  const [operation, setOperation] = useState<"save" | "photo" | null>(null);
  const busy = operation !== null;
  const [error, setError] = useState<string | null>(null);
  const editing = editor?.existing;
  const problem = editor ? botDraftError(profiles, editor.draft, editing) : null;
  const growthDisabled = busy || !writable || problem === "conflict";
  const unsupportedPhoto = Boolean(editor?.draft.avatarImage && !supportsPhotos);
  const warning = modelUnavailable
    ? m(msg("Model unavailable"))
    : unsupportedPhoto
      ? m(msg("This server does not support image uploads."))
      : problem === "duplicate"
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
  const changeDraft = (change: (draft: BotDraft) => BotDraft) => {
    setError(null);
    setEditor((current) => current && { ...current, draft: change(current.draft) });
  };
  const update = <Key extends keyof BotDraft>(field: Key, value: BotDraft[Key]) => {
    changeDraft((draft) => ({
      ...draft,
      [field]: value,
      ...(field === "avatar" ? { avatarImage: null } : {}),
    }));
  };
  const projects = useProjects();
  const scratchRoot = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => config?.scratchWorkspaceRoot,
  );
  const ruleProject =
    props.projectId && editor
      ? availableBotWorkspaces(projects, props.environmentId, scratchRoot).find(
          (project) => project.id === props.projectId,
        )
      : null;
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
  const choosePhoto = async () => {
    if (inFlight.current || !supportsPhotos) return false;
    inFlight.current = true;
    setOperation("photo");
    const outcome = await settlePromise(pickBotAvatarPhoto);
    inFlight.current = false;
    setOperation(null);
    if (outcome._tag !== "Success") return false;
    if (outcome.value) update("avatarImage", outcome.value);
    return true;
  };
  const submit = async (remove: boolean) => {
    if (!remove && (unsupportedPhoto || invalidModelChange)) return;
    if (!editor || inFlight.current || !writable || busy) return;
    inFlight.current = true;
    setOperation("save");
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
    setOperation(null);
    inFlight.current = false;
    if (outcome._tag !== "Success" || !outcome.value) {
      setError(m(msg("Couldn't save Bots. Try again.")));
      return;
    }
    // Creating from a machine header must never pick a Bot in the open composer.
    if (props.createOnly) {
      props.onClose();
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
      if (saved && hasChats) {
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
      dismissDisabled={busy}
      pages={
        pickingModel && modelConfig
          ? [
              {
                key: "agent",
                title: m(msg("Default agent")),
                onBack: () => setPickingModel(false),
                confirm: { label: m(msg("Done")), onPress: () => setPickingModel(false) },
                children: (
                  <BotModelPickerPage
                    environmentId={props.environmentId}
                    providerGroups={groupByProvider(
                      models.filter(
                        (model) =>
                          !model.isUnavailable &&
                          !model.isRetired &&
                          botModelAvailable(modelConfig, model.selection),
                      ),
                    )}
                    selection={agent}
                    onChange={(model) => update("defaultModelSelection", model)}
                  />
                ),
              },
            ]
          : []
      }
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
            {props.createOnly && props.hostLabel ? (
              <Text className="text-sm text-foreground-muted">{props.hostLabel}</Text>
            ) : null}
            {fields.map((field) => (
              <View key={field.key} className="gap-1.5">
                <Text className="font-t3-medium text-sm text-foreground-muted">{field.label}</Text>
                {field.key === "avatar" ? (
                  <BotAvatarField
                    bot={editor.draft}
                    disabled={busy}
                    onChange={(value) => update("avatar", value)}
                    onChoosePhoto={supportsPhotos ? choosePhoto : undefined}
                  />
                ) : (
                  <TextInput
                    accessibilityLabel={field.label}
                    editable={!busy}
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
                )}
                {field.key === "avatar" && modelConfig ? (
                  <>
                    <Text className="mt-2.5 font-t3-medium text-sm text-foreground-muted">
                      {m(msg("Default agent"))}
                    </Text>
                    <View className="flex-row flex-wrap items-center gap-1.5">
                      <Chip
                        label={
                          agent
                            ? `${picked?.providerLabel ?? agent.instanceId} · ${picked?.shortName ?? picked?.label ?? agent.model}`
                            : m(msg("Use thread defaults"))
                        }
                        trailingIcon="chevron.right"
                        disabled={busy}
                        onPress={() => setPickingModel(true)}
                      />
                      {agent ? (
                        <Chip
                          label={m(msg("Use thread defaults"))}
                          disabled={busy}
                          onPress={() => update("defaultModelSelection", null)}
                        />
                      ) : null}
                    </View>
                  </>
                ) : null}
              </View>
            ))}
            {ruleProject ? (
              <View className="flex-row">
                <Chip
                  label={m(msg`Add a rule for ${{ project: ruleProject.title }}`)}
                  icon="plus"
                  disabled={busy}
                  onPress={() => {
                    update(
                      "memory",
                      editor.draft.memory +
                        (editor.draft.memory ? "\n" : "") +
                        botMemoryPrefix(ruleProject.id),
                    );
                  }}
                />
              </View>
            ) : null}
            <Text className="text-sm text-foreground-muted">
              {m(msg("Unmarked rules apply across projects. Never include secrets."))}
            </Text>
            {supportsGrowth ? (
              <ListSection separated>
                <ListToggleRow
                  label={m(msg("Personality growth"))}
                  description={m(
                    msg(
                      "About every 3 days, the Home chat model reviews new messages in that chat. Project chats are excluded. This may use your quota. Turn off to stop learning and using saved habits.",
                    ),
                  )}
                  value={editor.draft.growth?.enabled ?? false}
                  disabled={growthDisabled}
                  onValueChange={(enabled) =>
                    changeDraft((draft) => setBotGrowthEnabled(draft, enabled))
                  }
                />
                {editor.draft.growth?.traits.map(({ date, text }, index) => (
                  <ListRowLayout
                    key={date + text}
                    label={date}
                    description={text}
                    accessory={
                      <IconButton
                        icon="trash"
                        accessibilityLabel={m(msg`Remove habit ${{ habit: text }}`)}
                        tintColorClassName="accent-foreground-muted"
                        disabled={growthDisabled}
                        onPress={() => changeDraft((draft) => removeBotGrowthTrait(draft, index))}
                      />
                    }
                  />
                ))}
              </ListSection>
            ) : null}
            {error || warning ? (
              <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
                {error ?? warning}
              </Text>
            ) : null}
            <Button
              label={hasChats ? m(msg("Save")) : m(msg("Save and use"))}
              tone="primary"
              fullWidth
              loading={operation === "save"}
              disabled={
                problem !== null || !writable || unsupportedPhoto || invalidModelChange || busy
              }
              onPress={() => void submit(false)}
            />
            <Button
              label={m(msg("Cancel"))}
              tone="text"
              fullWidth
              disabled={busy}
              onPress={props.createOnly ? props.onClose : () => setEditor(null)}
            />
            {editing ? (
              <Button
                label={m(msg("Delete Bot"))}
                tone="danger"
                fullWidth
                disabled={busy || !writable}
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
                    props.onPick?.(bot);
                    props.onClose();
                  }}
                >
                  <BotAvatar bot={bot} size={28} />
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
