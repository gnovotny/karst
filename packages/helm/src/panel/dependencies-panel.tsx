import type { JSX } from "@solidjs/web";
import { Badge, Button, Callout, Checkbox, TextField, TextFieldInput } from "@karst/catalog";
import type {
  DependencyChangeDiagnosticV1,
  DependencyChangeResultV2,
  DependencyChangeStatusV2,
  DirectDependencyV1,
} from "@karst/authoring-surface/dependency-change-contract";
import { createSignal, For, onCleanup, Show } from "solid-js";

import { CenteredFailure, CenteredLoading } from "./centered-state";
import {
  addOperation,
  changeLine,
  HELD_DIALOG_CLOSED,
  heldDialog,
  newPackageLine,
  reviewHeld,
  type HeldDialog,
} from "./dependencies-model";
import { HELM_SHELL_CHANGED_EVENT, helmTabVisible } from "./helm-shell";
import type { DependencyChannel, DependencyReply } from "./dependency-channel";
import { DEPENDENCY_REVIEW_EVENT, takeDependencyReview } from "./dependency-review";
import { DiagnosticText } from "./diagnostic-text";
import { RowCard, CardRow, TitledSection } from "./settings-layout";
import { ConfirmDialog } from "./settings-confirm";

/** A request that did not settle a change: its refusal's diagnostics, or why its outcome is unknown. */
type Failure =
  | { readonly kind: "refused"; readonly diagnostics: readonly DependencyChangeDiagnosticV1[] }
  | { readonly kind: "unknown"; readonly message: string };

/** A chat step's Review of a change that no longer waits for confirmation. */
const NOT_WAITING = "That change no longer waits for confirmation.";

const failureOf = (reply: DependencyReply<unknown>): Failure | null =>
  reply.kind === "refused" || reply.kind === "unknown" ? reply : null;

function FailureText(props: { readonly failure: Failure }): JSX.Element {
  return (
    <>
      <Show when={props.failure.kind === "refused" && props.failure.diagnostics}>
        {(diagnostics) => <DiagnosticText diagnostics={diagnostics()} />}
      </Show>
      <Show when={props.failure.kind === "unknown" && props.failure.message}>
        {(message) => <span class="block break-words">{message()}</span>}
      </Show>
    </>
  );
}

/**
 * The project's direct packages, each with Update and Remove, an add row, and Update all. A held
 * change opens a dialog to install or decline it. A spinner or the read failure stands in until the
 * service answers a status read; a project without the dependency route shows one line.
 */
export function DependenciesSection(props: { readonly channel: DependencyChannel }): JSX.Element {
  // Folded until opened; the loading and loaded forms share it.
  const [unfolded, setUnfolded] = createSignal(false);
  const [status, setStatus] = createSignal<DependencyChangeStatusV2 | null>(null);
  const [name, setName] = createSignal("");
  const [range, setRange] = createSignal("");
  const [dev, setDev] = createSignal(false);
  // The request that runs: its button shows `loading`, every other control waits disabled.
  const [running, setRunning] = createSignal<string | null>(null);
  const busy = (): boolean => running() !== null;
  const waits = (action: string): boolean => busy() && running() !== action;
  const [failure, setFailure] = createSignal<Failure | null>(null);
  // The package whose Remove asks for confirmation; the dialog keeps its name while it closes.
  const [removing, setRemoving] = createSignal<DirectDependencyV1 | null>(null);
  const [removeName, setRemoveName] = createSignal("");
  // The last held change asked about; the dialog keeps its list while it closes.
  const [asked, setAsked] = createSignal<DependencyChangeResultV2 | null>(null);
  let disposed = false;
  let unsubscribe: (() => void) | undefined;
  onCleanup(() => {
    disposed = true;
    unsubscribe?.();
  });

  const held = (): DependencyChangeResultV2 | null => {
    const pending = status()?.pending ?? null;
    return pending?.outcome === "confirmation-required" ? pending : null;
  };
  // The held-change dialog opens by itself once per held change, while the Settings tab shows.
  // A read passes the id it read: a signal set in the same tick reads its old value until flush.
  const [dialog, setDialog] = createSignal<HeldDialog>(HELD_DIALOG_CLOSED);
  const syncDialog = (heldId: string | null): void => {
    setDialog((prior) => heldDialog(prior, heldId, helmTabVisible(document, "settings")));
  };
  const closeDialog = (): void => {
    setDialog((prior) => ({ ...prior, open: false }));
  };
  // Showing the tab again rereads a route that answered 404 (bound later, after a restart).
  let wasVisible = helmTabVisible(document, "settings");
  const onShell = (): void => {
    const visible = helmTabVisible(document, "settings");
    if (visible && !wasVisible && unavailable()) void refresh();
    wasVisible = visible;
    syncDialog(held()?.changeId ?? null);
  };
  document.addEventListener(HELM_SHELL_CHANGED_EVENT, onShell);
  onCleanup(() => document.removeEventListener(HELM_SHELL_CHANGED_EVENT, onShell));

  // The last read's failure: with no status held it stands in for the section, otherwise the list
  // may be stale. A route that answers 404 shows the note until a later read is served.
  const [unavailable, setUnavailable] = createSignal(false);
  const [readFailure, setReadFailure] = createSignal<Failure | null>(null);
  /** Reread on activity notices while the route serves; the subscription's replay is not a notice. */
  const listen = (): void => {
    if (unsubscribe !== undefined) return;
    let replaying = true;
    unsubscribe = props.channel.subscribe(() => {
      if (!replaying) void refresh();
    });
    replaying = false;
  };
  /** Read the status; the status served, else null. */
  const refresh = async (): Promise<DependencyChangeStatusV2 | null> => {
    const reply = await props.channel.status();
    if (disposed) return null;
    if (reply.kind === "unavailable") {
      unsubscribe?.();
      unsubscribe = undefined;
      setStatus(null);
      syncDialog(null);
      setReadFailure(null);
      setUnavailable(true);
      return null;
    }
    if (reply.kind !== "served") {
      setReadFailure(failureOf(reply));
      return null;
    }
    listen();
    setUnavailable(false);
    setReadFailure(null);
    setStatus(reply.value);
    const pending = reply.value.pending;
    if (pending?.outcome === "confirmation-required") setAsked(pending);
    syncDialog(pending?.outcome === "confirmation-required" ? pending.changeId : null);
    return reply.value;
  };
  const retry = (): void => {
    setReadFailure(null);
    void refresh();
  };
  // A chat step's Review (`requestDependencyReview`): open the dialog once a read shows that change
  // still held. One that has ended opens nothing; the step reads its ending.
  const review = async (): Promise<void> => {
    const changeId = takeDependencyReview();
    if (changeId === undefined) return;
    // The read's own status: a signal set in this tick reads its old value until flush.
    const read = await refresh();
    if (disposed || read === null) return;
    if (read.pending?.changeId === changeId) setDialog(reviewHeld(changeId));
    else setFailure({ kind: "unknown", message: NOT_WAITING });
  };
  const onReview = (): void => void review();
  document.addEventListener(DEPENDENCY_REVIEW_EVENT, onReview);
  onCleanup(() => document.removeEventListener(DEPENDENCY_REVIEW_EVENT, onReview));
  void refresh().then(review);

  const act = async (
    action: string,
    start: () => Promise<DependencyReply<DependencyChangeResultV2>>,
  ): Promise<void> => {
    setRunning(action);
    setFailure(null);
    try {
      const reply = await start();
      if (disposed) return;
      setFailure(failureOf(reply));
      if (action === "add" && reply.kind === "served" && reply.value.outcome === "accepted") {
        setName("");
        setRange("");
        setDev(false);
      }
      const read = await refresh();
      // A failed Install closes the dialog so its error shows; Review reopens it.
      if (action === "confirm" && (failureOf(reply) !== null || read === null)) closeDialog();
    } finally {
      if (!disposed) setRunning(null);
    }
  };
  const shown = (): DependencyChangeResultV2 | null => status()?.pending ?? status()?.last ?? null;
  const changeable = (): boolean => status()?.direct.some((item) => !item.release) ?? false;

  return (
    <Show
      when={status()}
      fallback={
        <TitledSection
          data-dependencies=""
          title="Packages"
          open={unfolded()}
          onOpenChange={setUnfolded}
          description={
            unavailable() ? "Not available in history-sourced local projects." : undefined
          }
        >
          <Show when={!unavailable()}>
            <RowCard>
              <Show
                when={readFailure()}
                fallback={<CenteredLoading label="Loading packages" class="p-4" />}
              >
                {(value) => (
                  <CenteredFailure class="p-4" data-dependencies-read-error="">
                    <p>
                      <FailureText failure={value()} />
                    </p>
                    <Button type="button" size="sm" variant="secondary" onClick={retry}>
                      Retry
                    </Button>
                  </CenteredFailure>
                )}
              </Show>
            </RowCard>
          </Show>
        </TitledSection>
      }
    >
      {(current) => (
        <TitledSection
          data-dependencies=""
          title="Packages"
          open={unfolded()}
          onOpenChange={setUnfolded}
          actions={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={waits("update-all") || !changeable()}
              loading={running() === "update-all"}
              onClick={() => {
                setUnfolded(true);
                void act("update-all", () => props.channel.run({ kind: "update" }));
              }}
            >
              Update all
            </Button>
          }
        >
          <RowCard>
            <form
              class="flex flex-wrap items-center gap-2 px-4 py-[11px]"
              onSubmit={(event) => {
                event.preventDefault();
                if (busy() || name().trim() === "") return;
                void act("add", () => props.channel.run(addOperation(name(), range(), dev())));
              }}
            >
              <TextField
                class="min-w-32 flex-[2_1_8rem]"
                value={name()}
                onChange={setName}
                disabled={busy()}
              >
                <TextFieldInput
                  aria-label="Package name"
                  data-dependencies-input="name"
                  placeholder="Package"
                  class="h-8"
                  autocomplete="off"
                  spellcheck={false}
                />
              </TextField>
              <TextField
                class="min-w-20 flex-[1_1_5rem]"
                value={range()}
                onChange={setRange}
                disabled={busy()}
              >
                <TextFieldInput
                  aria-label="Version range"
                  data-dependencies-input="range"
                  placeholder="Latest"
                  class="h-8"
                  autocomplete="off"
                  spellcheck={false}
                />
              </TextField>
              <Checkbox
                class="items-center text-xs"
                data-dependencies-input="dev"
                checked={dev()}
                disabled={busy()}
                onChange={setDev}
              >
                Dev
              </Checkbox>
              <Button
                type="submit"
                size="sm"
                disabled={waits("add") || name().trim() === ""}
                loading={running() === "add"}
              >
                Add
              </Button>
            </form>
            <For each={current().direct}>
              {(item) => (
                <CardRow
                  size="compact"
                  data-dependencies-package={item.name}
                  title={
                    <span class="inline-flex min-w-0 items-center gap-1.5">
                      <span class="min-w-0 break-all">{item.name}</span>
                      <Show when={item.dev}>
                        <Badge variant="secondary">dev</Badge>
                      </Show>
                      <Show when={item.release}>
                        <Badge variant="outline">Karst</Badge>
                      </Show>
                    </span>
                  }
                  description={item.version ?? `${item.range || "*"} · not locked`}
                >
                  <Show when={!item.release}>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={waits(`update:${item.name}`)}
                      loading={running() === `update:${item.name}`}
                      onClick={() =>
                        void act(`update:${item.name}`, () =>
                          props.channel.run({ kind: "update", name: item.name }),
                        )
                      }
                    >
                      Update
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={waits(`remove:${item.name}`)}
                      loading={running() === `remove:${item.name}`}
                      onClick={() => {
                        setRemoveName(item.name);
                        setRemoving(item);
                      }}
                    >
                      Remove
                    </Button>
                  </Show>
                </CardRow>
              )}
            </For>
          </RowCard>
          <div class="grid gap-1 px-[5px] text-xs text-muted-foreground">
            <Show when={busy()}>
              <p role="status">This can take a few minutes.</p>
            </Show>
            <Show when={!busy() ? shown() : null}>
              {(result) => (
                <div data-dependencies-result={result().outcome} class="grid gap-1">
                  <p role="status" class="flex flex-wrap items-center gap-2">
                    {changeLine(result())}
                    <Show when={held()}>
                      {(change) => (
                        <Button
                          type="button"
                          size="xs"
                          variant="secondary"
                          onClick={() => setDialog(reviewHeld(change().changeId))}
                        >
                          Review
                        </Button>
                      )}
                    </Show>
                  </p>
                  <DiagnosticText diagnostics={[...result().diagnostics, ...result().warnings]} />
                </div>
              )}
            </Show>
          </div>
          <Show when={failure()}>
            {(value) => (
              <Callout variant="error" role="alert" data-dependencies-error="">
                <FailureText failure={value()} />
              </Callout>
            )}
          </Show>
          <Show when={readFailure()}>
            {(value) => (
              <Callout variant="error" role="alert" data-dependencies-read-error="">
                <span class="block">Could not reread the packages; the list may be stale.</span>
                <FailureText failure={value()} />
              </Callout>
            )}
          </Show>
          <ConfirmDialog
            open={removing() !== null}
            destructive
            title={`Remove ${removeName()}?`}
            description="Uninstalls it and drops it from package.json."
            action="Remove"
            onCancel={() => setRemoving(null)}
            onConfirm={() => {
              const item = removing();
              setRemoving(null);
              if (item !== null)
                void act(`remove:${item.name}`, () =>
                  props.channel.run({ kind: "remove", name: item.name }),
                );
            }}
          />
          <ConfirmDialog
            open={dialog().open && running() !== "decline"}
            title="Install new packages?"
            description={
              <>
                <ul data-dependencies-new="" class="list-disc space-y-1 pl-4">
                  <For each={asked()?.newPackages ?? []}>
                    {(item) => <li class="break-words">{newPackageLine(item)}</li>}
                  </For>
                </ul>
                <p>Decline installs nothing.</p>
              </>
            }
            cancel="Decline"
            action="Install"
            loading={running() === "confirm"}
            disabled={waits("confirm")}
            onDismiss={closeDialog}
            onCancel={() => {
              const change = held();
              if (change === null || busy()) return;
              void act("decline", () => props.channel.resolve(change.changeId, false));
            }}
            onConfirm={() => {
              const change = held();
              if (change !== null)
                void act("confirm", () => props.channel.resolve(change.changeId, true));
            }}
          />
        </TitledSection>
      )}
    </Show>
  );
}
