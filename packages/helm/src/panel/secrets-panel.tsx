import type { JSX } from "@solidjs/web";
import { Button, Callout, TextField, TextFieldInput } from "@karst/catalog";
import { createSignal, For, onCleanup, Show } from "solid-js";

import { isPublicSecretName, type SecretChangeV1, type SecretsStatusV1 } from "../secrets-protocol";
import { CenteredFailure, CenteredLoading } from "./centered-state";
import { NoteText } from "./diagnostic-text";
import { settingsNote, type SettingsNote } from "./settings-note";
import type { RestartNeeds } from "./restart-banner";
import { secretsAppliedNotice } from "./secrets-applied";
import { SECRETS_STALE_CODE, type SecretsChannel, type SecretsReply } from "./secrets-channel";
import { ConfirmDialog, held } from "./settings-confirm";
import { RowCard, CardRow, TitledSection } from "./settings-layout";

/** The open form: a new entry (`name` typed), or a value for a listed or missing name. */
type SecretsForm = { readonly kind: "add" } | { readonly kind: "value"; readonly name: string };

/** What a reply that is not a status says. */
const replyMessage = (reply: Exclude<SecretsReply, { kind: "served" }>): SettingsNote =>
  reply.kind === "refused"
    ? settingsNote("", reply.diagnostics)
    : settingsNote(reply.kind === "unknown" ? reply.message : "Secrets are unavailable.");

/** The value a status shows for `name`: public names only. */
const publicValue = (status: SecretsStatusV1, name: string): string | undefined =>
  status.values.find((entry) => entry.name === name)?.value;

/**
 * The project `.env`: its names, Replace and Delete per name (Delete asks through `ConfirmDialog`),
 * an add form, and the names server code reads that `.env` lacks. A `PUBLIC_` value is shown and
 * edited in plain text; every other value is write-only: the service never returns one. The service
 * applies a save to the running app; the section runs `onRestart`, the Project section's Restart,
 * only when the save's `applied` outcome requires a restart, and reports what the save leaves
 * waiting through `onRestartNeed` (`secretsAppliedNotice`). A service without the route hides the
 * section.
 */
export function SecretsSection(props: {
  readonly channel: SecretsChannel;
  readonly onRestart?: () => void;
  /** After each saved `set`: what it leaves waiting for the tab's Restart banner. */
  readonly onRestartNeed?: (need: RestartNeeds["secrets"]) => void;
}): JSX.Element {
  // Folded until opened; the loading and loaded forms share it.
  const [unfolded, setUnfolded] = createSignal(false);
  const [status, setStatus] = createSignal<SecretsStatusV1 | null>(null);
  const [unavailable, setUnavailable] = createSignal(false);
  const [readFailure, setReadFailure] = createSignal<SettingsNote | null>(null);
  // The save that runs, a removal or a value: its button shows `loading`, the other waits disabled.
  const [saving, setSaving] = createSignal<"remove" | "value" | null>(null);
  const busy = (): boolean => saving() !== null;
  const [notice, setNotice] = createSignal<(SettingsNote & { readonly error: boolean }) | null>(
    null,
  );
  const [form, setForm] = createSignal<SecretsForm | null>(null);
  // The name whose Delete dialog is open; `deleteName` keeps it while the dialog closes.
  const [deleting, setDeleting] = createSignal<string | null>(null);
  const deleteName = held(deleting);
  const [name, setName] = createSignal("");
  const [value, setValue] = createSignal("");
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  const refresh = async (): Promise<void> => {
    const reply = await props.channel.status();
    if (disposed) return;
    if (reply.kind === "served") setStatus(reply.value);
    else if (status() === null) {
      if (reply.kind === "unavailable") setUnavailable(true);
      else setReadFailure(replyMessage(reply));
    }
  };
  void refresh();

  const open = (next: SecretsForm): void => {
    setForm(next);
    setDeleting(null);
    setName("");
    setNotice(null);
    const current = status();
    setValue(next.kind === "value" && current ? (publicValue(current, next.name) ?? "") : "");
  };
  /** Whether the open form's value is public, so it is typed in plain text. */
  const formPublic = (): boolean => {
    const current = form();
    return (
      current !== null && isPublicSecretName(current.kind === "add" ? name().trim() : current.name)
    );
  };
  const close = (): void => {
    setForm(null);
    setDeleting(null);
    setName("");
    setValue("");
  };
  /**
   * One save at a time; a stale refusal reloads the names; a saved change restarts the app only
   * when its outcome says so. The reply closes the Delete dialog either way.
   */
  const save = async (change: SecretChangeV1): Promise<void> => {
    const current = status();
    if (!current || busy()) return;
    setSaving("remove" in change ? "remove" : "value");
    setNotice(null);
    try {
      const reply = await props.channel.set(current.digest, [change]);
      if (disposed) return;
      setDeleting(null);
      if (reply.kind === "served") {
        setStatus(reply.value);
        close();
        const outcome = secretsAppliedNotice(reply.value.applied, props.onRestart !== undefined);
        setNotice(
          outcome.code === null
            ? { ...settingsNote(outcome.text), error: false }
            : {
                ...settingsNote("", [{ code: outcome.code, message: outcome.text }]),
                error: true,
              },
        );
        props.onRestartNeed?.(outcome.need);
        if (outcome.restart) props.onRestart?.();
        return;
      }
      if (
        reply.kind === "refused" &&
        reply.diagnostics.some((item) => item.code === SECRETS_STALE_CODE)
      ) {
        setNotice({ ...settingsNote(".env changed on disk; reloaded. Try again."), error: true });
        await refresh();
      } else {
        setNotice({ ...replyMessage(reply), error: true });
      }
    } finally {
      if (!disposed) setSaving(null);
    }
  };
  const submit = (): void => {
    const current = form();
    if (!current) return;
    void save({ name: current.kind === "add" ? name().trim() : current.name, value: value() });
  };
  const malformed = (): boolean => (status()?.malformed.length ?? 0) > 0;
  const blocked = (): boolean => busy() || malformed();

  const description = "PUBLIC_ values reach client code.";

  return (
    <Show
      when={status()}
      fallback={
        <Show when={!unavailable()}>
          <TitledSection
            open={unfolded()}
            onOpenChange={setUnfolded}
            title="Secrets"
            description={description}
          >
            <RowCard>
              <Show
                when={readFailure()}
                fallback={<CenteredLoading label="Loading secrets" class="p-4" />}
              >
                {(failure) => (
                  <CenteredFailure class="p-4" data-secrets-read-error="">
                    <p>
                      <NoteText note={failure()} />
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setReadFailure(null);
                        void refresh();
                      }}
                    >
                      Retry
                    </Button>
                  </CenteredFailure>
                )}
              </Show>
            </RowCard>
          </TitledSection>
        </Show>
      }
    >
      {(current) => (
        <TitledSection
          data-secrets=""
          title="Secrets"
          open={unfolded()}
          onOpenChange={setUnfolded}
          description={description}
          class="gap-2"
          actions={
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={blocked() || form()?.kind === "add"}
              onClick={() => {
                setUnfolded(true);
                open({ kind: "add" });
              }}
            >
              Add
            </Button>
          }
        >
          <Show when={current().malformed.length > 0}>
            <Callout variant="error" role="alert" data-secrets-malformed="">
              <For each={current().malformed}>
                {(line) => (
                  <p>
                    .env line {String(line.line)} is not NAME=value ({line.reason}).
                  </p>
                )}
              </For>
              <p>Fix .env by hand to save again.</p>
            </Callout>
          </Show>
          <Show when={notice()}>
            {(shown) => (
              <Callout
                variant={shown().error ? "warning" : "default"}
                role={shown().error ? "alert" : "status"}
                data-secrets-notice=""
              >
                <NoteText note={shown()} />
              </Callout>
            )}
          </Show>
          <RowCard data-secrets-names="">
            <For each={current().missing}>
              {(missing) => (
                <CardRow
                  size="compact"
                  data-secrets-missing-name={missing}
                  title={<span class="break-all font-mono text-xs">{missing}</span>}
                  description="Read by code, not set"
                >
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={blocked()}
                    onClick={() => open({ kind: "value", name: missing })}
                  >
                    Set
                  </Button>
                </CardRow>
              )}
            </For>
            <For
              each={current().names}
              fallback={
                <Show when={current().missing.length === 0}>
                  <CardRow size="compact" title="No secrets yet." />
                </Show>
              }
            >
              {(entry) => (
                <CardRow
                  size="compact"
                  data-secrets-name={entry}
                  title={<span class="break-all font-mono text-xs">{entry}</span>}
                  description={
                    <Show
                      when={current().values.find((item) => item.name === entry)}
                      fallback="Write-only"
                    >
                      {(shown) => (
                        <span class="break-all font-mono" data-secrets-value="">
                          {shown().value}
                        </span>
                      )}
                    </Show>
                  }
                >
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={blocked()}
                    onClick={() => open({ kind: "value", name: entry })}
                  >
                    Replace
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={blocked()}
                    onClick={() => {
                      close();
                      setDeleting(entry);
                    }}
                  >
                    Delete
                  </Button>
                </CardRow>
              )}
            </For>
            <Show when={form()}>
              {(edit) => (
                <CardRow
                  data-secrets-form=""
                  title={
                    edit().kind === "add" ? (
                      "New secret"
                    ) : (
                      <span class="break-all font-mono text-xs">
                        {(edit() as { readonly name: string }).name}
                      </span>
                    )
                  }
                  description={
                    formPublic()
                      ? "Public: visible to client code."
                      : "Write-only: not shown again."
                  }
                  below={
                    <form
                      class="space-y-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                      }}
                    >
                      <Show when={edit().kind === "add"}>
                        <TextField value={name()} onChange={setName}>
                          <TextFieldInput
                            aria-label="Name"
                            placeholder="NAME"
                            autocomplete="off"
                            spellcheck={false}
                            class="h-8 font-mono text-xs"
                          />
                        </TextField>
                      </Show>
                      <TextField value={value()} onChange={setValue}>
                        <TextFieldInput
                          aria-label="Value"
                          placeholder="Value"
                          type={formPublic() ? "text" : "password"}
                          autocomplete="off"
                          spellcheck={false}
                          class="h-8 font-mono text-xs"
                        />
                      </TextField>
                      <div class="flex justify-end gap-2">
                        <Button type="button" size="sm" variant="ghost" onClick={close}>
                          Cancel
                        </Button>
                        <Button
                          type="submit"
                          size="sm"
                          disabled={
                            saving() === "remove" ||
                            malformed() ||
                            (edit().kind === "add" && name().trim() === "")
                          }
                          loading={saving() === "value"}
                        >
                          Save
                        </Button>
                      </div>
                    </form>
                  }
                />
              )}
            </Show>
          </RowCard>
          <ConfirmDialog
            open={deleting() !== null}
            title={
              <>
                Delete <span class="break-all font-mono">{deleteName()}</span>?
              </>
            }
            description="Removes it from .env. Its value is lost."
            action="Delete"
            destructive
            loading={saving() === "remove"}
            disabled={saving() === "value" || malformed()}
            onConfirm={() => {
              const target = deleting();
              if (target !== null) void save({ name: target, remove: true });
            }}
            onCancel={() => setDeleting(null)}
          />
        </TitledSection>
      )}
    </Show>
  );
}
