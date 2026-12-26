import type { ProviderOptionDescriptor, ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestratorMcpTarget } from "@t3tools/contracts/orchestratorMcp";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { botModelOptionAllowed } from "@t3tools/shared/bots";
import { selectableProviderOptionChoices, withLegacyUltracodeEffort } from "@t3tools/shared/model";

import { providerOptionDescriptors } from "./delegatedTaskModes.ts";

const ACP_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");

export const advertisedModel = (provider: ServerProvider, model: string) =>
  provider.models.find((candidate) => candidate.slug === model) ??
  provider.models.find((candidate) =>
    candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
  );

export const selectsModel = (selection: ModelSelection, provider: ServerProvider, model: string) =>
  selection.instanceId === provider.instanceId &&
  (advertisedModel(provider, selection.model)?.slug ?? selection.model) ===
    (advertisedModel(provider, model)?.slug ?? model);

/** A folder's own provider config can add models that only its workspace snapshot lists. */
export const withWorkspaceModels = (
  providers: ReadonlyArray<ServerProvider>,
  cwd: string | undefined,
): ReadonlyArray<ServerProvider> =>
  cwd === undefined
    ? providers
    : providers.map((provider) => {
        const models = provider.workspaceSnapshots?.find(
          (snapshot) => snapshot.cwd === cwd,
        )?.models;
        return models === undefined ? provider : { ...provider, models };
      });

/**
 * On the generic ACP driver an unlisted model can belong to the catalog another picked option
 * switches to (an agent's provider choice). Returns the listed model whose descriptors offer that
 * switch; the ACP session checks the model against the catalog the agent advertises after applying
 * it. Other drivers hand an unknown slug straight to their CLI, so they keep the up-front refusal.
 */
export const modelCatalogSwitchedByOptions = (
  provider: ServerProvider,
  model: string,
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
) => {
  if (
    provider.driver !== ACP_DRIVER_KIND ||
    options === undefined ||
    advertisedModel(provider, model) !== undefined
  ) {
    return undefined;
  }
  return provider.models.find((candidate) =>
    options.some((selection) => {
      const descriptor = candidate.capabilities?.optionDescriptors?.find(
        (entry) => entry.id === selection.id,
      );
      return (
        descriptor?.type === "select" &&
        descriptor.role === undefined &&
        descriptor.currentValue !== selection.value &&
        descriptor.options.some((choice) => choice.id === selection.value)
      );
    }),
  );
};

export function providerConstraints(
  provider: ServerProvider | undefined,
  supportsOrchestrationV2: boolean,
): ReadonlyArray<string> {
  const constraints: Array<string> = [];
  if (!supportsOrchestrationV2) {
    constraints.push("No V2 provider adapter is registered.");
  }
  if (provider === undefined) return constraints;
  if (!isProviderAvailable(provider)) {
    constraints.push(provider.unavailableReason ?? "Provider driver is unavailable.");
  }
  if (!provider.enabled) {
    constraints.push("Provider instance is disabled.");
    // Disabled snapshots contain placeholders for installation, health, and auth.
    return constraints;
  }
  if (!provider.installed) constraints.push("Provider executable is not installed.");
  if (provider.status === "error" || provider.status === "disabled") {
    constraints.push(provider.message ?? `Provider status is ${provider.status}.`);
  }
  if (provider.auth.status === "unauthenticated") {
    constraints.push("Provider is not authenticated.");
  }
  return constraints;
}

/** Skip checks without descriptors; reject duplicate IDs because consumers disagree on precedence. */
export function invalidOptionSelections(
  selections: ReadonlyArray<ProviderOptionSelection>,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  const seen = new Set<string>();
  for (const selection of selections) {
    if (seen.has(selection.id)) {
      problems.push(`Option ${selection.id} was specified more than once.`);
      continue;
    }
    seen.add(selection.id);
    if (descriptors === undefined) continue;
    const descriptor = descriptors.find((candidate) => candidate.id === selection.id);
    if (descriptor === undefined) {
      const known = descriptors.map((candidate) => candidate.id).join(", ");
      problems.push(`Unknown option ${selection.id}; supported options: ${known || "none"}.`);
      continue;
    }
    if (descriptor.type === "boolean" && typeof selection.value !== "boolean") {
      problems.push(`Option ${selection.id} expects a boolean value.`);
      continue;
    }
    if (
      descriptor.type === "select" &&
      !descriptor.options.some((choice) => choice.id === selection.value)
    ) {
      const choices = selectableProviderOptionChoices(descriptor)
        .map((choice) => choice.id)
        .join(", ");
      problems.push(`Option ${selection.id} must be one of: ${choices}.`);
    }
  }
  return problems;
}

// A model-only override stays on the Bot's instance. A different instance or an explicit
// driver gets its own catalog and options, never a model name borrowed from the Bot.
export function botTaskTarget(
  selection: ModelSelection | undefined,
  target: OrchestratorMcpTarget | undefined,
) {
  if (
    !selection ||
    (target?.providerInstanceId !== undefined &&
      target.providerInstanceId !== selection.instanceId) ||
    (target?.driverKind !== undefined && target.providerInstanceId === undefined)
  )
    return target;
  return {
    ...target,
    providerInstanceId: selection.instanceId,
    model: target?.model ?? selection.model,
  };
}

export function botTaskOptions(
  provider: ServerProvider,
  selection: ModelSelection,
  overrides?: ReadonlyArray<ProviderOptionSelection>,
) {
  if (!selection.options?.length || overrides?.length === 0) return overrides;
  const descriptors = providerOptionDescriptors(provider);
  const defaults = selection.options.filter(
    (pick) =>
      botModelOptionAllowed(pick) &&
      !descriptors.some(
        (descriptor) => descriptor.id === pick.id && !botModelOptionAllowed(descriptor),
      ),
  );
  if (!defaults.length) return overrides;
  if (!overrides) return defaults;
  return [
    ...defaults.filter((pick) => !overrides.some((override) => override.id === pick.id)),
    ...overrides,
  ];
}

/** The one-shot @Bot path starts no provider in the parent, and cannot fall back to it. */
export function botMentionTarget(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
  cwd: string | undefined,
) {
  const provider = withWorkspaceModels(providers, cwd).find(
    (p) => p.instanceId === selection.instanceId,
  );
  if (!provider || providerConstraints(provider, true).length > 0) return;
  const { instanceId, model } = selection;
  const picks = botTaskOptions(provider, selection);
  const listed =
    advertisedModel(provider, model) ?? modelCatalogSwitchedByOptions(provider, model, picks);
  if (!listed && provider.models.length > 0) return;
  const descriptors = listed?.capabilities?.optionDescriptors;
  const options = withLegacyUltracodeEffort(descriptors, picks);
  if (options && invalidOptionSelections(options, descriptors).length > 0) return;
  return {
    modelSelection: { instanceId, model, ...(options === undefined ? {} : { options }) },
    supportedRuntimeModes: provider.supportedRuntimeModes,
  };
}
