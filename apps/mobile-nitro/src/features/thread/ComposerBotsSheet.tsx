import { environmentProjects } from "../../state/threads.ts";
import { BotFolderPicker } from "./BotFolderPicker.tsx";
import { BotHome } from "./BotHome.tsx";
import {
  botDraft,
  resolveBotWorkspace,
  botMemoryPrefix,
  botDraftError,
  botProfilesPatch,
  botTemplates,
  removeBot,
  saveBot,
  type BotDraft,
} from "@t3tools/client-runtime/bots";
import { BOT_LIMITS, type BotProfile } from "@t3tools/contracts/bots";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { runAtomCommand, settlePromise } from "@t3tools/client-runtime/state/runtime";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { T3UIKit } from "app-t3uikit";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Fragment, useRef, useState } from "react";
import { renderRoot, Text, View, ViewController } from "nitro-ui-renderer";
import { m as mNow, useLocale, useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { setComposerBot } from "../../state/composerDrafts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection, GroupedRow } from "../../ui/Grouped.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirm } from "../../ui/uikit.ts";
import { FieldRow } from "../settings/controls.tsx";

interface SheetTarget {
  readonly session: number;
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
  readonly projectId: ProjectId | undefined;
  readonly homeId: string | undefined;
  readonly selectedId: string | undefined;
}
const sheetTargetAtom = Atom.make<SheetTarget | null>(null).pipe(Atom.keepAlive);
let sheet: ViewController | undefined;
let native: T3UIKit | undefined;
let sessions = 0;

export function openComposerBotsSheet(input: Omit<SheetTarget, "session">) {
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
  const profiles =
    useAtomValue(
      serverEnvironment.configValueAtom(target.environmentId),
      (config) => config?.settings.botProfiles,
    ) ?? [];
  const hasChats = useAtomValue(
    serverEnvironment.configValueAtom(target.environmentId),
    (config) => config?.botChats === true,
  );
  const hasWorkspaces = useAtomValue(
    serverEnvironment.configValueAtom(target.environmentId),
    (config) => config?.botWorkspaces === true,
  );
  const [homeId, setHomeId] = useState<string | null>(target.homeId ?? null);
  const homeBot = hasChats && homeId ? profiles.find((bot) => bot.id === homeId) : null;
  const writable = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(target.environmentId),
  );
  const [memoryKey, setMemoryKey] = useState(0);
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
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const { project: ruleProject, missing } = resolveBotWorkspace({
    environmentId: target.environmentId,
    projects,
    defaultProjectId: hasWorkspaces ? editor?.draft.defaultProjectId : null,
    currentProjectId: target.projectId,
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
  const pick = (bot?: BotProfile) => {
    if (appAtomRegistry.get(sheetTargetAtom)?.session !== target.session) return;
    setComposerBot(target.draftKey, bot ? { botId: bot.id, botRevision: bot.revision } : undefined);
    appAtomRegistry.set(sheetTargetAtom, null);
    native?.dismissSheet();
  };
  const submit = async (remove: boolean) => {
    if (!editor || inFlight.current || !writable || saving || (!remove && missingFolder)) return;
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
    setSaving(true);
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
    setSaving(false);
    inFlight.current = false;
    if (outcome._tag !== "Success" || !outcome.value) {
      setError(m(msg("Couldn't save Bots. Try again.")));
      return;
    }
    const next = outcome.value;
    if (remove) {
      if (target.selectedId === editing?.id) pick();
      else setEditor(null);
    } else {
      const saved = next.find((bot) =>
        editing ? bot.id === editing.id : !profiles.some((prev) => prev.id === bot.id),
      );
      if (saved && hasWorkspaces) {
        if (appAtomRegistry.get(sheetTargetAtom)?.session !== target.session) return;
        if (target.selectedId === saved.id)
          setComposerBot(target.draftKey, { botId: saved.id, botRevision: saved.revision });
        setHomeId(saved.id);
        setEditor(null);
      } else if (saved) pick(saved);
    }
  };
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
          {fields.map((field) => (
            <Fragment key={field.key}>
              <GroupedSection title={field.label}>
                <FieldRow
                  key={field.key === "memory" ? memoryKey : field.key}
                  disabled={saving}
                  defaultValue={editor.draft[field.key]}
                  onChange={(value) => update(field.key, value)}
                  multiline={field.key === "prompt" || field.key === "memory"}
                  verbatim
                  takesEdit={(_, value) => value.length > field.limit}
                />
              </GroupedSection>
              {field.key === "avatar" && hasWorkspaces ? (
                <BotFolderPicker
                  mode="default"
                  environmentId={target.environmentId}
                  value={editor.draft.defaultProjectId}
                  disabled={saving}
                  onBusy={setSaving}
                  onChoose={(id) => update("defaultProjectId", id)}
                />
              ) : null}
            </Fragment>
          ))}
          {ruleProjectId ? (
            <Button
              label={
                ruleProject
                  ? m(msg`Add a rule for ${{ project: ruleProject.title }}`)
                  : m(msg("Add a rule for this project"))
              }
              icon="plus"
              compact
              disabled={saving}
              onPress={() => {
                if (ruleProjectId) {
                  update(
                    "memory",
                    editor.draft.memory +
                      (editor.draft.memory ? "\n" : "") +
                      botMemoryPrefix(ruleProjectId),
                  );
                  setMemoryKey((key) => key + 1);
                }
              }}
            />
          ) : null}
          <Text fontSize={14} color={theme.muted}>
            {m(msg("Unmarked rules apply across projects. Never include secrets."))}
          </Text>
          {error || warning ? (
            <Text fontSize={14} color={theme.danger}>
              {error ?? warning ?? ""}
            </Text>
          ) : null}
          <Button
            label={hasWorkspaces ? m(msg("Save")) : m(msg("Save and use"))}
            tone="primary"
            fullWidth
            disabled={saving || problem !== null || missingFolder || !writable}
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
              onPress={() => void submit(true)}
            />
          ) : null}
        </>
      ) : homeBot ? (
        <BotHome
          environmentId={target.environmentId}
          projectId={target.projectId}
          bot={homeBot}
          onBack={() => setHomeId(null)}
          {...(writable ? { onEdit: () => openEditor(botDraft(homeBot), homeBot) } : {})}
          onNavigate={(navigate) => {
            if (appAtomRegistry.get(sheetTargetAtom)?.session !== target.session) return;
            appAtomRegistry.set(sheetTargetAtom, null);
            native?.dismissSheet();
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
                      title={`${bot.avatar} ${bot.name}`}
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
