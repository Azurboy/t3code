import {
  BOT_LIMITS,
  DEFAULT_BOT_AVATAR,
  botDraft,
  botDraftError,
  botMemoryPrefix,
  botProfilesPatch,
  botTemplates,
  removeBot,
  resolveBotWorkspace,
  saveBot,
} from "@t3tools/client-runtime/bots";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotProfile } from "@t3tools/contracts/bots";
import { T, useGT, useLocale } from "gt-react";
import { ChevronRightIcon, ChevronDownIcon, FolderIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentLabel } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { BotWorkspacePicker, useBotWorkspaces } from "./BotWorkspacePicker";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Textarea } from "./ui/textarea";

export function BotEditor({
  environmentId,
  bot,
  project,
  onClose,
}: {
  environmentId: EnvironmentId;
  bot?: BotProfile;
  project?: { id: string; name: string };
  onClose: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const host = useEnvironmentLabel(environmentId);
  const profiles = useEnvironmentSettings(environmentId, (settings) => settings.botProfiles);
  const update = useUpdateEnvironmentSettings(environmentId);
  const canEdit = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [draft, setDraft] = useState(() => botDraft(bot));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const memoryInput = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const workspaces = useBotWorkspaces(environmentId);
  const { project: workspace, missing } = resolveBotWorkspace({
    environmentId,
    projects: workspaces.projects,
    defaultProjectId: draft.defaultProjectId,
  });
  const ruleProject = workspace
    ? { id: workspace.id, name: workspace.title }
    : workspaces.enabled && missing
      ? undefined
      : project;
  const missingFolder = workspaces.enabled && missing && !deleting;
  const error = botDraftError(profiles ?? [], deleting ? botDraft(bot) : draft, bot);
  const problem =
    profiles == null || !canEdit
      ? gt`Can't edit bots on this machine.`
      : error === "name"
        ? submitted
          ? gt`Enter a bot name.`
          : null
        : error === "duplicate"
          ? gt`A bot on this machine already has that name.`
          : error === "limit"
            ? gt`Check the profile lengths and number of skills or bots.`
            : error === "conflict"
              ? gt`This bot has changed. Close and reopen it to see the latest version.`
              : null;
  const save = () => {
    if (saving || !canEdit || !profiles || missingFolder) return;
    if (error && !(deleting && bot && error !== "conflict")) {
      setSubmitted(true);
      if (error === "name" || error === "duplicate") nameInput.current?.focus();
      return;
    }
    const next = deleting && bot ? removeBot(profiles, bot) : saveBot(profiles, draft, bot);
    setSaving(true);
    update(botProfilesPatch(profiles, next), {
      onSaved: onClose,
      onFailed: () => setSaving(false),
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup initialFocus={nameInput} bottomStickOnMobile>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
          onKeyDown={(event) => {
            if (
              (event.metaKey || event.ctrlKey) &&
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              !deleting
            ) {
              event.preventDefault();
              save();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {deleting && bot
                ? gt`Delete ${{ name: bot.name }}?`
                : bot
                  ? gt`Edit bot`
                  : gt`New bot`}
            </DialogTitle>
            <DialogDescription>
              {deleting
                ? gt`Existing chats will stay available. The bot's instructions and memory will be deleted.`
                : host
                  ? gt`Available across projects on ${{ host }}. Type @ in a chat to use this bot.`
                  : gt`Type @ in a chat to use this bot on this machine.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {!deleting ? (
              <>
                <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor={id + "-avatar"}>
                      <T>Avatar</T>
                    </Label>
                    <Input
                      id={id + "-avatar"}
                      value={draft.avatar}
                      placeholder={DEFAULT_BOT_AVATAR}
                      maxLength={BOT_LIMITS.avatar}
                      onChange={(event) => setDraft({ ...draft, avatar: event.target.value })}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={id + "-name"}>
                      <T>Name</T>
                    </Label>
                    <Input
                      ref={nameInput}
                      id={id + "-name"}
                      value={draft.name}
                      placeholder={gt`Bot name`}
                      maxLength={BOT_LIMITS.name}
                      aria-invalid={Boolean(problem && (error === "name" || error === "duplicate"))}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    />
                  </div>
                </div>
                {!bot && !draft.name && !draft.prompt && !draft.skills && !draft.memory ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">
                      <T>Templates</T>
                    </span>
                    {botTemplates(locale).map((template) => (
                      <Button
                        key={template.name}
                        size="xs-pill"
                        variant="outline"
                        onClick={() => {
                          setDraft({ ...template, defaultProjectId: draft.defaultProjectId });
                          nameInput.current?.select();
                        }}
                      >
                        <span aria-hidden>{template.avatar}</span>
                        {template.name}
                      </Button>
                    ))}
                  </div>
                ) : null}
                {workspaces.enabled ? (
                  <div className="space-y-1.5">
                    <Label htmlFor={id + "-workspace"}>
                      <T>Default working folder</T>
                    </Label>
                    <BotWorkspacePicker
                      environmentId={environmentId}
                      projects={workspaces.projects}
                      selectedId={draft.defaultProjectId}
                      onSelect={(selected) =>
                        setDraft((current) => ({ ...current, defaultProjectId: selected.id }))
                      }
                      onClear={() =>
                        setDraft((current) => ({ ...current, defaultProjectId: null }))
                      }
                    >
                      <Button
                        type="button"
                        id={id + "-workspace"}
                        variant="outline"
                        size="multiline"
                        className="w-full justify-start text-start"
                        aria-invalid={missingFolder}
                        disabled={saving}
                      >
                        <FolderIcon aria-hidden />
                        <span className="min-w-0 flex-1">
                          <bdi className="block truncate">
                            {workspace?.title ??
                              (missingFolder ? gt`Folder unavailable` : gt`Follow current project`)}
                          </bdi>
                          {workspace ? (
                            <bdi
                              className="block whitespace-normal break-all text-xs text-muted-foreground"
                              dir="ltr"
                            >
                              {workspace.workspaceRoot}
                            </bdi>
                          ) : null}
                        </span>
                        <ChevronDownIcon aria-hidden className="text-muted-foreground" />
                      </Button>
                    </BotWorkspacePicker>
                    {missingFolder ? (
                      <p className="text-xs text-destructive" role="alert">
                        <T>Choose another folder or follow the current project.</T>
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        <T>
                          Only for new chats. Home stays separate and @ uses the current thread’s
                          folder.
                        </T>
                      </p>
                    )}
                  </div>
                ) : null}
                <div className="space-y-1.5">
                  <Label htmlFor={id + "-prompt"}>
                    <T>Instructions</T>
                  </Label>
                  <Textarea
                    id={id + "-prompt"}
                    rows={3}
                    value={draft.prompt}
                    placeholder={gt`Who it is and what it does`}
                    maxLength={BOT_LIMITS.prompt}
                    onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
                  />
                </div>
                <details className="group/advanced" open={bot ? true : undefined}>
                  <summary className="flex cursor-pointer items-center gap-1 text-sm font-medium text-secondary-label">
                    <ChevronRightIcon
                      className="size-3.5 group-open/advanced:rotate-90"
                      aria-hidden
                    />
                    <T>Skills and memory</T>
                  </summary>
                  <div className="mt-3 space-y-3">
                    <div className="space-y-1.5">
                      <Label htmlFor={id + "-skills"}>
                        <T>Skills</T>
                      </Label>
                      <Textarea
                        id={id + "-skills"}
                        rows={1}
                        value={draft.skills}
                        placeholder={gt`Skill names, separated by commas or new lines`}
                        onChange={(event) => setDraft({ ...draft, skills: event.target.value })}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <Label htmlFor={id + "-memory"}>
                          <T>Bot memory</T>
                        </Label>
                        {ruleProject ? (
                          <Button
                            variant="ghost-muted"
                            size="xs"
                            onClick={() => {
                              const prefix = botMemoryPrefix(ruleProject.id);
                              setDraft({
                                ...draft,
                                memory:
                                  (draft.memory ? draft.memory.trimEnd() + "\n" : "") + prefix,
                              });
                              memoryInput.current?.focus();
                            }}
                          >
                            <PlusIcon aria-hidden />
                            <span className="max-w-48 truncate">{gt`Rule for ${{ project: ruleProject.name }}`}</span>
                          </Button>
                        ) : null}
                      </div>
                      <Textarea
                        ref={memoryInput}
                        id={id + "-memory"}
                        rows={3}
                        value={draft.memory}
                        maxLength={BOT_LIMITS.memory}
                        placeholder={gt`One reusable rule per line`}
                        onChange={(event) => setDraft({ ...draft, memory: event.target.value })}
                      />
                      <p className="text-xs text-muted-foreground">
                        <T>
                          General rules apply across projects. Keep project facts in the project and
                          leave out secrets.
                        </T>
                      </p>
                    </div>
                  </div>
                </details>
              </>
            ) : null}
            {problem ? (
              <p role="alert" className="text-sm text-destructive">
                {problem}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            {bot && !deleting ? (
              <div className="me-auto">
                <Button
                  variant="ghost-destructive"
                  disabled={saving}
                  onClick={() => setDeleting(true)}
                >
                  <Trash2Icon aria-hidden />
                  <T>Delete bot</T>
                </Button>
              </div>
            ) : null}
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => (deleting ? setDeleting(false) : onClose())}
            >
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              variant={deleting ? "destructive" : "default"}
              disabled={saving || !canEdit || !profiles || missingFolder || error === "conflict"}
            >
              {saving
                ? gt`Saving…`
                : deleting
                  ? gt`Delete bot`
                  : bot
                    ? gt`Save changes`
                    : gt`Create bot`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
