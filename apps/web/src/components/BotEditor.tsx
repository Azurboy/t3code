import { useAtomValue } from "@effect/atom-react";
import { connectionCatalogDisplayUrl } from "@t3tools/client-runtime/connection";
import {
  BOT_LIMITS,
  DEFAULT_BOT_AVATAR,
  botDraft,
  botDraftError,
  botMemoryPrefix,
  botProfilesPatch,
  botTemplates,
  removeBot,
  removeBotGrowthTrait,
  saveBot,
  setBotGrowthEnabled,
} from "@t3tools/client-runtime/bots";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotProfile } from "@t3tools/contracts/bots";
import { T, useGT, useLocale } from "gt-react";
import { ChevronRightIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { environmentCatalog } from "~/connection/catalog";
import { settingsScopeEnvironmentLabels } from "./settings/settingsScopeAxis";
import { useEnvironmentScope } from "~/state/session";
import { serverEnvironment } from "~/state/server";
import { BotAvatarPicker } from "./BotAvatarPicker";
import { BotModelPicker } from "./BotModelPicker";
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
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";

// Use the same machine labels as Settings. Keep the distinguishing part visible in a narrow sidebar.
export function useBotHostLabel(environmentId: EnvironmentId, compact = false) {
  return useAtomValue(environmentCatalog.catalogValueAtom, (catalog) => {
    if (compact && catalog.entries.size < 2) return undefined;
    const entry = catalog.entries.get(environmentId);
    if (!entry) return undefined;
    const label = entry.target.label;
    const matches = [...catalog.entries.values()]
      .filter((candidate) => candidate.target.label === label)
      .map((candidate) => ({
        environmentId: candidate.target.environmentId,
        label,
        displayUrl: connectionCatalogDisplayUrl(candidate),
      }));
    const host = matches.find((candidate) => candidate.environmentId === environmentId);
    if (!host || matches.length === 1) return label;
    const { secondary } = settingsScopeEnvironmentLabels(host, matches);
    return compact ? secondary : `${label} · ${secondary}`;
  });
}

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
  const host = useBotHostLabel(environmentId);
  const profiles = useEnvironmentSettings(environmentId, (settings) => settings.botProfiles);
  const update = useUpdateEnvironmentSettings(environmentId);
  const canEdit = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [draft, setDraft] = useState(() => botDraft(bot));
  const canUpload = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.botAvatarImages === true,
  );
  const supportsBotModels = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.botModelDefaults === true,
  );
  const supportsGrowth = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.botGrowth === true,
  );
  const [loadingPhoto, setLoadingPhoto] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const memoryInput = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const error = botDraftError(profiles ?? [], deleting ? botDraft(bot) : draft, bot);
  const growthDisabled = saving || !canEdit || !profiles || error === "conflict";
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
    if (saving || loadingPhoto || !canEdit || !profiles) return;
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
                    <BotAvatarPicker
                      id={id + "-avatar"}
                      value={draft}
                      canUpload={canUpload}
                      disabled={saving || loadingPhoto}
                      onChange={(avatar) => setDraft((current) => ({ ...current, ...avatar }))}
                      onBusyChange={setLoadingPhoto}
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
                        disabled={saving || loadingPhoto}
                        onClick={() => {
                          setDraft({
                            ...draft,
                            ...template,
                            avatar:
                              draft.avatar && draft.avatar !== DEFAULT_BOT_AVATAR
                                ? draft.avatar
                                : template.avatar,
                          });
                          nameInput.current?.select();
                        }}
                      >
                        <span aria-hidden>{template.avatar}</span>
                        {template.name}
                      </Button>
                    ))}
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
                {supportsBotModels ? (
                  <BotModelPicker
                    environmentId={environmentId}
                    selection={draft.defaultModelSelection ?? null}
                    disabled={saving || !canEdit}
                    onChange={(defaultModelSelection) =>
                      setDraft((current) => ({ ...current, defaultModelSelection }))
                    }
                  />
                ) : null}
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
                        {project ? (
                          <Button
                            variant="ghost-muted"
                            size="xs"
                            onClick={() => {
                              const prefix = botMemoryPrefix(project.id);
                              setDraft({
                                ...draft,
                                memory:
                                  (draft.memory ? draft.memory.trimEnd() + "\n" : "") + prefix,
                              });
                              memoryInput.current?.focus();
                            }}
                          >
                            <PlusIcon aria-hidden />
                            <span className="max-w-48 truncate">{gt`Rule for ${{ project: project.name }}`}</span>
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
                    {supportsGrowth ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <Label htmlFor={id + "-growth"}>
                            <T>Personality growth</T>
                          </Label>
                          <Switch
                            id={id + "-growth"}
                            aria-describedby={id + "-growth-help"}
                            disabled={growthDisabled}
                            checked={draft.growth?.enabled ?? false}
                            onCheckedChange={(enabled) =>
                              setDraft((current) => setBotGrowthEnabled(current, enabled))
                            }
                          />
                        </div>
                        <p id={id + "-growth-help"} className="text-xs text-muted-foreground">
                          <T>
                            About every 3 days, the Home chat model reviews new messages in that
                            chat. Project chats are excluded. This may use your quota. Turn off to
                            stop learning and using saved habits.
                          </T>
                        </p>
                        {draft.growth?.traits.map(({ date, text }, index) => (
                          <div key={date + text} className="flex items-center gap-2 py-1">
                            <div className="min-w-0 flex-1">
                              <time dateTime={date} className="text-xs text-muted-foreground">
                                {date}
                              </time>
                              <p className="text-sm whitespace-pre-wrap wrap-anywhere">{text}</p>
                            </div>
                            <Button
                              variant="ghost-muted"
                              size="icon-sm"
                              aria-label={gt`Remove habit ${{ habit: text }}`}
                              disabled={growthDisabled}
                              onClick={() =>
                                setDraft((current) => removeBotGrowthTrait(current, index))
                              }
                            >
                              <Trash2Icon aria-hidden />
                            </Button>
                          </div>
                        ))}
                      </div>
                    ) : null}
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
                  disabled={saving || loadingPhoto}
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
              disabled={saving || loadingPhoto || !canEdit || !profiles || error === "conflict"}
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
