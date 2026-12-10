// A model chosen before a conversation's Pi started. The model picker
// keeps it in the conversation's draft (`ChatDraft.model`); before the draft's next message, or
// once Pi starts by other means (Start, a classifier handoff), the composer sets it (`chat.tsx`).
// Plain TS without JSX.
//
// Example: a chat whose Pi has not started holds `anthropic/claude-opus-5-5` at `high`. Its first
// Send runs `start`, `set_model`, `set_thinking_level`, then sends the message, and the draft drops
// the model. A refused command sends nothing and keeps the model and the draft.
//
// The picker lists `signedInAgentModels` before Pi starts and holds a chosen model at
// `startingThinkingLevel`; Helm Providers' default model row lists and saves by the same rules.

import type { HelmCommandFailure, HelmCommandResult } from "./binding";
import type { HelmCommandV1, PiThinkingLevel } from "./protocol";
import type { SettingsSnapshotV1 } from "./settings-protocol";

/** A model chosen while Pi is not attached. It applies when the chat next starts Pi. */
export interface HeldModel {
  readonly provider: string;
  readonly modelId: string;
  readonly thinkingLevel: PiThinkingLevel;
}

const LEVELS: ReadonlySet<string> = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export function thinkingLevel(value: unknown): value is PiThinkingLevel {
  return typeof value === "string" && LEVELS.has(value);
}

/** A model a picker lists: the model, its provider, and the thinking levels it offers when known. */
export interface ModelRow {
  readonly provider: string;
  readonly id: string;
  readonly name?: string;
  readonly thinkingLevels?: readonly PiThinkingLevel[];
}

/**
 * Agent models of signed-in providers (a saved login or environment access), in catalogue order:
 * no Pi is needed to read them.
 */
export function signedInAgentModels(snapshot: SettingsSnapshotV1): ModelRow[] {
  const signedIn = new Set(
    snapshot.providers
      .filter(
        (provider) =>
          provider.kinds.includes("agent") &&
          (provider.credential === "saved" || provider.credential === "ambient"),
      )
      .map((provider) => provider.id),
  );
  return snapshot.models
    .filter((model) => signedIn.has(model.provider))
    .map((model) => ({
      provider: model.provider,
      id: model.id,
      name: model.name,
      thinkingLevels: model.thinkingLevels.filter(thinkingLevel),
    }));
}

/**
 * The level a newly chosen model starts at: `current` when the model offers it, else `low`, else
 * the model's first level (`off` when it lists none). The composer's held model and Providers'
 * default model choose by this rule.
 */
export function startingThinkingLevel<T extends string>(
  offered: readonly T[],
  current: string | undefined,
): T | "off" {
  const kept = offered.find((level) => level === current);
  if (kept !== undefined) return kept;
  return offered.find((level) => level === "low") ?? offered[0] ?? "off";
}

/** `value` as a held model; undefined when it is not one. */
export function ownHeldModel(value: unknown): HeldModel | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  if (
    typeof source.provider !== "string" ||
    typeof source.modelId !== "string" ||
    !thinkingLevel(source.thinkingLevel)
  )
    return undefined;
  return Object.freeze({
    provider: source.provider,
    modelId: source.modelId,
    thinkingLevel: source.thinkingLevel,
  });
}

export type HeldModelResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: HelmCommandFailure };

/**
 * Starts Pi when it is not attached, then sets the held model and thinking level, in that order.
 * Stops at the first refusal; the caller sends its message only on `ok`.
 */
export async function applyHeldModel(
  command: (command: HelmCommandV1) => Promise<HelmCommandResult>,
  attached: boolean,
  held: HeldModel,
): Promise<HeldModelResult> {
  const steps: HelmCommandV1[] = [
    ...(attached ? [] : [{ type: "start" } as const]),
    { type: "set_model", provider: held.provider, modelId: held.modelId },
    { type: "set_thinking_level", level: held.thinkingLevel },
  ];
  for (const step of steps) {
    const result = await command(step);
    if (!result.ok) return { ok: false, failure: result.failure };
  }
  return { ok: true };
}

/**
 * The classifier models of signed-in providers: the rows Helm's Classifier model row and the model
 * picker's Classifier section list.
 */
export function classifierRows(snapshot: SettingsSnapshotV1): ModelRow[] {
  const signedIn = new Set(
    snapshot.providers
      .filter(
        (provider) =>
          provider.kinds.includes("classifier") &&
          (provider.credential === "saved" || provider.credential === "ambient"),
      )
      .map((provider) => provider.id),
  );
  return snapshot.classifier.models
    .filter((model) => signedIn.has(model.provider))
    .map((model) => ({ provider: model.provider, id: model.id, name: model.name }));
}

/**
 * The classifier model shown chosen: the saved model while it is listed, else the saved provider's
 * first listed model (its default); null when none is listed.
 */
export function classifierChoice(snapshot: SettingsSnapshotV1): ModelRow | null {
  const rows = classifierRows(snapshot);
  const saved = snapshot.classifier;
  return (
    rows.find((row) => row.provider === saved.provider && row.id === saved.model) ??
    rows.find((row) => row.provider === saved.provider) ??
    null
  );
}

type ClassifierSettings = Pick<
  SettingsSnapshotV1["classifier"],
  "provider" | "model" | "helpers" | "spellCheck" | "nextSteps" | "chatTitles"
>;

/** The `save-classifier` body: the saved classifier settings with only `patch` changed. */
export function classifierSettingsSave(
  classifier: SettingsSnapshotV1["classifier"],
  patch: Partial<ClassifierSettings>,
) {
  return {
    op: "save-classifier",
    provider: patch.provider ?? classifier.provider,
    model: patch.model ?? classifier.model,
    helpers: patch.helpers ?? classifier.helpers,
    spellCheck: patch.spellCheck ?? classifier.spellCheck,
    nextSteps: patch.nextSteps ?? classifier.nextSteps,
    chatTitles: patch.chatTitles ?? classifier.chatTitles,
  } as const;
}
