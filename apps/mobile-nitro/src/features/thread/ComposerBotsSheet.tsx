import { environmentProjects } from "../../state/threads.ts";
import { BotHome } from "./BotHome.tsx";
import {
  botDraft,
  botModelAvailable,
  availableBotWorkspaces,
  botMemoryPrefix,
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
import { runAtomCommand, settlePromise } from "@t3tools/client-runtime/state/runtime";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { T3UIKit } from "app-t3uikit";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useRef, useState } from "react";
import { renderRoot, Text, View, ViewController } from "nitro-ui-renderer";
import { m as mNow, useLocale, useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { pickBotAvatarPhoto } from "../../state/composerAttachments.ts";
import { setComposerBot } from "../../state/composerDrafts.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { BotAvatar } from "../../ui/BotAvatar.tsx";
import { BotAvatarField } from "./BotAvatarField.tsx";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection, GroupedRow } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirm } from "../../ui/uikit.ts";
import { FieldRow, ToggleRow, ValueRow } from "../settings/controls.tsx";
import { ModelPickerContent } from "../modelPicker/ModelPicker.tsx";
import { buildModelOptions, findModelOption } from "../modelPicker/modelOptions.ts";

type SheetInput = { readonly environmentId: EnvironmentId } & (
  | {
      readonly createOnly: true;
      readonly hostLabel: string | undefined;
      readonly projectId?: never;
      readonly homeId?: never;
      readonly selectedId?: never;
    }
  | {
      readonly createOnly?: false;
      readonly draftKey: string;
      readonly projectId: ProjectId | undefined;
      readonly homeId: string | undefined;
      readonly selectedId: string | undefined;
    }
);
type SheetTarget = SheetInput & { readonly session: number };
const sheetTargetAtom = Atom.make<SheetTarget | null>(null).pipe(Atom.keepAlive);
let sheet: ViewController | undefined;
let native: T3UIKit | undefined;
let sessions = 0;

export function openComposerBotsSheet(input: SheetInput) {
  const target = { ...input, session: ++sessions };
  appAtomRegistry.set(sheetTargetAtom, target);
  if (!sheet) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SheetHost />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  native ??= new T3UIKit();
  native.presentSheet(
    sheet,
    mNow(msg("Bots")),
    "",
    () => {},
    () => {
      if (appAtomRegistry.get(sheetTargetAtom)?.session === target.session)
        appAtomRegistry.set(sheetTargetAtom, null);
    },
  );
}

function SheetHost() {
  const target = useAtomValue(sheetTargetAtom);
  return target ? <SheetContent key={target.session} target={target} /> : null;
}

function SheetContent({ target }: { readonly target: SheetTarget }) {
  const theme = useTheme();
  const m = useMessages();
  const configuredProfiles = useAtomValue(
    serverEnvironment.configValueAtom(target.environmentId),
    (config) => config?.settings.botProfiles,
  );
  const profiles = configuredProfiles ?? [];
  const hasChats = useAtomValue(
    serverEnvironment.configValueAtom(target.environmentId),
    (config) => config?.botChats === true,
  );
  const supportsPhotos = useAtomValue(
    serverEnvironment.configValueAtom(target.environmentId),
    (config) => config?.botAvatarImages === true,
  );
  const supportsGrowth = useAtomValue(
    serverEnvironment.configValueAtom(target.environmentId),
    (config) => config?.botGrowth === true,
  );
  const [homeId, setHomeId] = useState<string | null>(target.homeId ?? null);
  const homeBot = hasChats && homeId ? profiles.find((bot) => bot.id === homeId) : null;
  const connected = useAtomValue(
    environmentPresentations.presentationAtom(target.environmentId),
    (presentation) => presentation?.connection.phase === "connected",
  );
  const canWrite = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(target.environmentId),
  );
  const writable =
    canWrite && (!target.createOnly || (connected && hasChats && configuredProfiles != null));
  const [memoryKey, setMemoryKey] = useState(0);
  const locale = useLocale();
  const [editor, setEditor] = useState<{ draft: BotDraft; existing?: BotProfile } | null>(() =>
    target.createOnly ? { draft: botDraft() } : null,
  );
  const [modelQuery, setModelQuery] = useState<string | null>(null);
  const modelConfig = useAtomValue(
    serverEnvironment.configValueAtom(target.environmentId),
    (config) => (editor && config?.botModelDefaults ? config : null),
  );
  const agent = editor?.draft.defaultModelSelection ?? null;
  const modelUnavailable = !!modelConfig && !!agent && !botModelAvailable(modelConfig, agent);
  const invalidModelChange = modelUnavailable && agent !== editor?.existing?.defaultModelSelection;
  const picked =
    agent && findModelOption(modelConfig, buildModelOptions(modelConfig, agent, null), agent);
  const [busy, setBusy] = useState(false);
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
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const scratchRoot = useAtomValue(
    serverEnvironment.configValueAtom(target.environmentId),
    (config) => config?.scratchWorkspaceRoot,
  );
  const ruleProject =
    target.projectId && editor
      ? availableBotWorkspaces(projects, target.environmentId, scratchRoot).find(
          (project) => project.id === target.projectId,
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
  const dismiss = () => {
    if (appAtomRegistry.get(sheetTargetAtom)?.session !== target.session) return;
    appAtomRegistry.set(sheetTargetAtom, null);
    native?.dismissSheet();
  };
  const pick = (bot?: BotProfile) => {
    if (target.createOnly || appAtomRegistry.get(sheetTargetAtom)?.session !== target.session)
      return;
    setComposerBot(target.draftKey, bot ? { botId: bot.id, botRevision: bot.revision } : undefined);
    dismiss();
  };
  const choosePhoto = async () => {
    if (inFlight.current || !supportsPhotos) return false;
    inFlight.current = true;
    setBusy(true);
    const outcome = await settlePromise(pickBotAvatarPhoto);
    inFlight.current = false;
    setBusy(false);
    if (outcome._tag !== "Success") return false;
    if (outcome.value) update("avatarImage", outcome.value);
    return true;
  };
  const submit = async (remove: boolean) => {
    if (!remove && (unsupportedPhoto || invalidModelChange)) return;
    if (!editor || inFlight.current || !writable || busy) return;
    if (
      remove &&
      editing &&
      !(await confirm({
        title: m(msg`Delete ${{ name: editing.name }}?`),
        message: m(msg("This removes its instructions, skills and memory from this computer.")),
        confirmText: m(msg("Delete")),
        destructive: true,
      }))
    )
      return;
    if (appAtomRegistry.get(sheetTargetAtom)?.session !== target.session || inFlight.current)
      return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const outcome = await settlePromise(async () => {
      const next =
        remove && editing
          ? removeBot(profiles, editing)
          : saveBot(profiles, editor.draft, editing, randomUUID);
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId: target.environmentId, input: { patch: botProfilesPatch(profiles, next) } },
        { reportFailure: false },
      );
      return result._tag === "Success" ? next : null;
    });
    setBusy(false);
    inFlight.current = false;
    if (outcome._tag !== "Success" || !outcome.value) {
      setError(m(msg("Couldn't save Bots. Try again.")));
      return;
    }
    if (target.createOnly) return dismiss();
    const next = outcome.value;
    if (remove) {
      if (target.selectedId === editing?.id) pick();
      else setEditor(null);
    } else {
      const saved = next.find((bot) =>
        editing ? bot.id === editing.id : !profiles.some((prev) => prev.id === bot.id),
      );
      if (saved && hasChats) {
        if (appAtomRegistry.get(sheetTargetAtom)?.session !== target.session) return;
        if (target.selectedId === saved.id)
          setComposerBot(target.draftKey, { botId: saved.id, botRevision: saved.revision });
        setHomeId(saved.id);
        setEditor(null);
      } else if (saved) pick(saved);
    }
  };
  if (modelConfig && modelQuery !== null) {
    return (
      <View layout={{ flex: 1 }} style={{ background: theme.sheet }}>
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 12,
            paddingVertical: 6,
          }}
        >
          <View layout={{ flex: 1 }}>
            <FieldRow
              key={JSON.stringify([agent?.instanceId, agent?.model])}
              defaultValue={modelQuery}
              placeholder={m(msg("Find a model"))}
              onChange={setModelQuery}
            />
          </View>
          <Button compact tone="text" label={m(msg("Done"))} onPress={() => setModelQuery(null)} />
        </View>
        <ModelPickerContent
          bot={{
            kind: "bot",
            environmentId: target.environmentId,
            selection: agent,
            query: modelQuery,
            onSelectModel: (selection) => {
              update("defaultModelSelection", selection);
              setModelQuery("");
            },
          }}
        />
      </View>
    );
  }
  return (
    <ScrollPage
      key={editor ? "edit" : (homeBot?.id ?? "list")}
      gap={16}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      {editor ? (
        <>
          <Text fontSize={18} fontWeight="medium" color={theme.foreground}>
            {editing ? m(msg("Edit Bot")) : m(msg("New Bot"))}
          </Text>
          {target.createOnly && target.hostLabel ? (
            <Text fontSize={14} color={theme.muted}>
              {target.hostLabel}
            </Text>
          ) : null}
          {fields.map((field) => (
            <GroupedSection key={field.key} title={field.label}>
              {field.key === "avatar" ? (
                <BotAvatarField
                  bot={editor.draft}
                  disabled={busy}
                  onChange={(value) => update("avatar", value)}
                  onChoosePhoto={supportsPhotos ? choosePhoto : undefined}
                />
              ) : (
                <FieldRow
                  key={field.key === "memory" ? memoryKey : field.key}
                  disabled={busy}
                  defaultValue={editor.draft[field.key]}
                  onChange={(value) => update(field.key, value)}
                  multiline={field.key === "prompt" || field.key === "memory"}
                  verbatim
                  takesEdit={(_, value) => value.length > field.limit}
                />
              )}
            </GroupedSection>
          ))}
          {ruleProject ? (
            <Button
              label={m(msg`Add a rule for ${{ project: ruleProject.title }}`)}
              icon="plus"
              compact
              disabled={busy}
              onPress={() => {
                update(
                  "memory",
                  editor.draft.memory +
                    (editor.draft.memory ? "\n" : "") +
                    botMemoryPrefix(ruleProject.id),
                );
                setMemoryKey((key) => key + 1);
              }}
            />
          ) : null}
          <Text fontSize={14} color={theme.muted}>
            {m(msg("Unmarked rules apply across projects. Never include secrets."))}
          </Text>
          {supportsGrowth ? (
            <GroupedSection separated>
              <ToggleRow
                title={m(msg("Personality growth"))}
                description={m(
                  msg(
                    "About every 3 days, the Home chat model reviews new messages in that chat. Project chats are excluded. This may use your quota. Turn off to stop learning and using saved habits.",
                  ),
                )}
                value={editor.draft.growth?.enabled ?? false}
                disabled={growthDisabled}
                onChange={(enabled) => changeDraft((draft) => setBotGrowthEnabled(draft, enabled))}
              />
              {editor.draft.growth?.traits.map(({ date, text }, index) => (
                <GroupedRow
                  key={date + text}
                  title={date}
                  subtitle={text}
                  subtitleLines={0}
                  accessory={
                    <Pressable
                      accessibilityTitle={m(msg`Remove habit ${{ habit: text }}`)}
                      disabled={growthDisabled}
                      onPress={() => changeDraft((draft) => removeBotGrowthTrait(draft, index))}
                      layout={{
                        width: 44,
                        height: 44,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Icon
                        name="trash"
                        size={18}
                        color={growthDisabled ? theme.tertiary : theme.muted}
                      />
                    </Pressable>
                  }
                />
              ))}
            </GroupedSection>
          ) : null}
          {modelConfig ? (
            <GroupedSection>
              <ValueRow
                label={m(msg("Default agent"))}
                value={
                  agent
                    ? `${picked?.providerLabel ?? agent.instanceId} · ${picked?.shortName ?? agent.model}`
                    : m(msg("Use thread defaults"))
                }
                chevron="right"
                disabled={busy}
                onPress={() => setModelQuery("")}
              />
              {agent ? (
                <GroupedRow
                  title={m(msg("Use thread defaults"))}
                  disabled={busy}
                  onPress={() => update("defaultModelSelection", null)}
                />
              ) : null}
            </GroupedSection>
          ) : null}
          {error || warning ? (
            <Text fontSize={14} color={theme.danger}>
              {error ?? warning ?? ""}
            </Text>
          ) : null}
          <Button
            label={target.createOnly || hasChats ? m(msg("Save")) : m(msg("Save and use"))}
            tone="primary"
            fullWidth
            disabled={
              busy || problem !== null || !writable || unsupportedPhoto || invalidModelChange
            }
            onPress={() => void submit(false)}
          />
          <Button
            label={m(msg("Cancel"))}
            tone="text"
            fullWidth
            disabled={busy}
            onPress={target.createOnly ? dismiss : () => setEditor(null)}
          />
          {editing ? (
            <Button
              label={m(msg("Delete Bot"))}
              tone="danger"
              fullWidth
              disabled={busy || !writable}
              onPress={() => void submit(true)}
            />
          ) : null}
        </>
      ) : homeBot ? (
        <BotHome
          environmentId={target.environmentId}
          bot={homeBot}
          onBack={() => setHomeId(null)}
          {...(writable ? { onEdit: () => openEditor(botDraft(homeBot), homeBot) } : {})}
          onNavigate={(navigate) => {
            if (appAtomRegistry.get(sheetTargetAtom)?.session !== target.session) return;
            dismiss();
            navigate();
          }}
        />
      ) : (
        <>
          <Text fontSize={14} color={theme.muted}>
            {m(msg("Choose a Bot for your next message. You can also type @ in the composer."))}
          </Text>
          {profiles.length > 0 ? (
            <GroupedSection separated>
              {profiles.map((bot) => (
                <View key={bot.id} layout={{ flexDirection: "row", alignItems: "center" }}>
                  <View layout={{ flex: 1 }}>
                    <GroupedRow
                      title={bot.name}
                      leading={<BotAvatar bot={bot} size={28} />}
                      subtitle={bot.prompt}
                      subtitleLines={1}
                      selected={target.selectedId === bot.id}
                      onPress={() => pick(bot)}
                    />
                  </View>
                  {hasChats ? (
                    <Button label={m(msg("Home"))} compact onPress={() => setHomeId(bot.id)} />
                  ) : writable ? (
                    <Button
                      label={m(msg("Edit"))}
                      tone="text"
                      compact
                      onPress={() => openEditor(botDraft(bot), bot)}
                    />
                  ) : null}
                </View>
              ))}
            </GroupedSection>
          ) : null}
          {writable ? (
            <>
              <Button
                label={m(msg("New Bot"))}
                icon="plus"
                tone="primary"
                fullWidth
                onPress={() => openEditor(botDraft())}
              />
              <GroupedSection title={m(msg("Start from a template"))} separated>
                {botTemplates(locale).map((template) => (
                  <GroupedRow
                    key={template.name}
                    title={`${template.avatar} ${template.name}`}
                    chevron
                    onPress={() => openEditor(template)}
                  />
                ))}
              </GroupedSection>
            </>
          ) : null}
        </>
      )}
    </ScrollPage>
  );
}
