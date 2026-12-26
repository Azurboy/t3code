import { useAtomValue } from "@effect/atom-react";
import { botModelAvailable, botModelOptionAllowed } from "@t3tools/client-runtime/bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { resolveModelFavoriteSlug } from "@t3tools/shared/serverSettings";
import { useGT } from "gt-react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import {
  providerInstanceEntriesFor,
  resolveSelectableProviderInstanceEntry,
} from "~/providerInstances";
import { useManagedPolicy } from "~/state/managedPolicy";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { ProviderModelPicker } from "./chat/ProviderModelPicker";
import { TraitsPicker } from "./chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingResetButton } from "./settings/settingsLayout";
import { Label } from "./ui/label";

export function BotModelPicker({
  environmentId,
  selection,
  disabled,
  onChange,
}: {
  environmentId: EnvironmentId;
  selection: ModelSelection | null;
  disabled: boolean;
  onChange: (selection: ModelSelection | null) => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const managedPolicy = useManagedPolicy(environmentId);
  const source = { providers, settings, managedPolicy };
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const model = selection
    ? resolveModelFavoriteSlug(providers, {
        provider: selection.instanceId,
        model: selection.model,
      })
    : "";
  const options = getCustomModelOptionsByInstance(
    settings,
    providers,
    selection?.instanceId,
    model,
    {
      keepHiddenSelection: true,
    },
  );
  const selected =
    selection &&
    botModelAvailable(source, selection) &&
    options.get(selection.instanceId)?.some((row) => row.slug === model && !row.isUnavailable)
      ? selection
      : null;
  const entry = resolveSelectableProviderInstanceEntry(
    entries,
    selected?.instanceId ?? settings.defaultModelSelection?.instanceId,
  );
  const row = selected && entry?.models.find((item) => item.slug === model);
  const optionDescriptors = row?.capabilities?.optionDescriptors?.filter(botModelOptionAllowed);
  const triggerClassName = SETTINGS_PICKER_TRIGGER_CLASSNAME + " max-w-full";
  const label = gt`Default agent`;
  const inherit = gt`Use thread defaults`;
  const unavailable =
    selection && !selected ? gt`${{ model: selection.model }} (Unavailable)` : null;

  return (
    <div
      role="group"
      aria-label={label}
      className="flex min-w-0 flex-wrap items-center justify-between gap-2"
    >
      <div className="flex items-center gap-1">
        <Label render={<span />}>{label}</Label>
        {selection ? (
          <SettingResetButton
            ariaLabel={inherit}
            tooltip={inherit}
            disabled={disabled}
            onClick={() => onChange(null)}
          />
        ) : null}
      </div>
      {entry ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <ProviderModelPicker
            environmentId={environmentId}
            disabled={disabled}
            activeInstanceId={entry.instanceId}
            model={selected ? model : ""}
            lockedProvider={null}
            instanceEntries={entries}
            modelOptionsByInstance={options}
            triggerClassName={triggerClassName}
            {...(!selected
              ? { triggerLabel: unavailable ?? inherit, triggerAriaLabel: unavailable ?? label }
              : {})}
            getModelDisabledReason={(instanceId, model) =>
              botModelAvailable(source, { instanceId, model })
                ? null
                : gt`${{ model }} (Unavailable)`
            }
            onInstanceModelChange={(instanceId, model) =>
              onChange(pickModelSelection(selection, instanceId, model))
            }
          />
          {selected && row && optionDescriptors?.length ? (
            <TraitsPicker
              provider={entry.driverKind}
              instanceId={entry.instanceId}
              models={[{ ...row, capabilities: { optionDescriptors } }]}
              model={model}
              modelOptions={selected.options ?? []}
              allowPromptInjectedEffort={false}
              closeOnClick={false}
              disabled={disabled}
              triggerClassName={triggerClassName}
              onModelOptionsChange={(options) =>
                onChange(createModelSelection(selected.instanceId, selected.model, options))
              }
            />
          ) : null}
        </div>
      ) : (
        <span className="truncate text-sm text-muted-foreground" role="status">
          {unavailable ?? gt`No providers available`}
        </span>
      )}
    </div>
  );
}
