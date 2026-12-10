import type { JSX } from "@solidjs/web";
import { Button, Callout } from "@karst/catalog";
import { showHelmToast } from "./helm-toaster";
import { createSignal, For, onCleanup, Show, type Accessor } from "solid-js";

import { CLOUDFLARE_TERMS_URLS } from "../project-deploy-protocol";
import {
  createDeployController,
  DEPLOY_STATE_INITIAL,
  deployView,
  type DeployChannel,
  type DeployController,
  type DeployState,
  type DeployView,
} from "./deploy-channel";
import { DiagnosticText, DisabledReason, NoteText } from "./diagnostic-text";
import { ConfirmDialog, held } from "./settings-confirm";
import { CardRow } from "./settings-layout";

/** The Deploy row's controller, its state as a signal, and the view at Helm's clock. */
export type DeployActions = Omit<DeployController, "state" | "dispose"> & {
  readonly view: Accessor<DeployView>;
  readonly state: Accessor<DeployState>;
  /** Helm's clock for the expiry, read every 30 s. */
  readonly now: Accessor<number>;
};

/** The Deploy row's state over its channel, with Helm's clock for the expiry. */
export function createDeployActions(channel: DeployChannel): DeployActions {
  const [state, setState] = createSignal<DeployState>(DEPLOY_STATE_INITIAL);
  const controller = createDeployController(channel, {
    changed: setState,
    toast: ({ diagnostics, description, ...toast }) =>
      showHelmToast({
        ...toast,
        description:
          diagnostics === undefined ? description : <DiagnosticText diagnostics={diagnostics} />,
      }),
  });
  const [now, setNow] = createSignal(Date.now());
  // The expiry reads expired by Helm's clock; a minute's lag is enough.
  const tick = setInterval(() => setNow(Date.now()), 30_000);
  onCleanup(() => {
    clearInterval(tick);
    controller.dispose();
  });
  controller.refresh();
  return { ...controller, state, now, view: () => deployView(state().reply, now()) };
}

const PUBLIC_TEXT =
  "The app is public, starts with an empty database, and is deleted after 60 minutes unless claimed.";

const link = (href: string, text: JSX.Element, mark: string): JSX.Element => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    class="underline"
    data-deploy-link={mark}
  >
    {text}
  </a>
);

/**
 * Deploy, in the Project section's Copies card: a button with its terms dialog, the running stage,
 * and the past deploys, newest first, each with its links, Update and Delete (after its dialog) while
 * live, Remove from list once ended. Without the route (no exporter) the row does not show.
 */
export function DeployRow(props: {
  readonly actions: DeployActions;
  /** Another Project action runs. */
  readonly waits: boolean;
  /** Whether this row shows the confirmations (`ProjectControls.dialogs`); true by default. */
  readonly dialogs?: boolean;
}): JSX.Element {
  const dialogs = (): boolean => props.dialogs !== false;
  const view = () => props.actions.view();
  const state = () => props.actions.state();
  return (
    <>
      <CardRow
        title="Deploy Solid app"
        data-project-deploy=""
        description="Deploys to a temporary Cloudflare page and can be claimed."
        below={
          <>
            <Show when={view().progress}>
              {(progress) => (
                <p
                  role="status"
                  class="text-xs text-muted-foreground"
                  data-project-deploy-progress=""
                >
                  {progress()}
                </p>
              )}
            </Show>
            <Show when={state().notice ?? view().failure}>
              {(failure) => (
                <Callout variant="error" role="alert" data-project-deploy-failure="">
                  <NoteText note={failure()} />
                </Callout>
              )}
            </Show>
            <Show when={view().unsaved}>
              {(unsaved) => (
                <Callout variant="warning" data-project-deploy-unsaved="">
                  <NoteText note={unsaved()} />
                </Callout>
              )}
            </Show>
            <Show when={view().deleted}>
              <p role="status" class="text-xs text-muted-foreground">
                Deleted the Worker and its database.
              </p>
            </Show>
            <Show when={view().rows.length > 0}>
              <ul class="grid gap-3" aria-label="Past deploys" data-project-deploy-list="">
                <For each={view().rows}>
                  {(row) => (
                    <li
                      class="grid gap-1 text-sm"
                      data-project-deploy-result=""
                      data-deploy-id={row.deployId}
                    >
                      {link(row.url, row.url, "app")}
                      <Show when={row.settling}>
                        <span class="text-xs text-muted-foreground">
                          The link can take a minute to work.
                        </span>
                      </Show>
                      <span class="text-xs text-muted-foreground">
                        {row.deployed} · {row.revision} ·{" "}
                        <Show when={row.claimUrl} fallback={row.standing}>
                          {(claimUrl) => link(claimUrl(), row.standing, "claim")}
                        </Show>
                      </span>
                      <div class="flex flex-wrap justify-end gap-2">
                        <Show
                          when={row.canDelete}
                          fallback={
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={props.waits || state().sending}
                              loading={state().changing === row.deployId}
                              aria-label={`Remove ${row.host} from list`}
                              data-page-action="forget-deploy"
                              onClick={() => props.actions.forget(row.deployId)}
                            >
                              Remove from list
                            </Button>
                          }
                        >
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={
                              props.waits ||
                              !view().enabled ||
                              state().confirm !== null ||
                              state().sending
                            }
                            loading={row.updating || state().updating === row.deployId}
                            aria-label={`Update ${row.host}`}
                            data-page-action="update-deploy"
                            onClick={() => props.actions.update(row.deployId)}
                          >
                            Update
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={props.waits || state().sending || row.updating}
                            loading={state().changing === row.deployId}
                            aria-label={`Delete ${row.host}`}
                            data-page-action="delete-deploy"
                            onClick={() => props.actions.askRemove(row.deployId)}
                          >
                            Delete
                          </Button>
                        </Show>
                      </div>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </>
        }
      >
        <DisabledReason note={view().reason} mark="deploy-blocked">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={props.waits || !view().enabled || state().confirm !== null || state().sending}
            loading={
              view().running ||
              (state().sending && state().changing === null && state().updating === null)
            }
            data-page-action="deploy"
            onClick={() => props.actions.ask()}
          >
            Deploy
          </Button>
        </DisabledReason>
      </CardRow>
      <DeployDialogs actions={props.actions} waits={props.waits} shown={dialogs()} />
    </>
  );
}

/**
 * Deploy's confirmations over `actions`: the terms before a Deploy, the Update that empties a
 * changed schema's data, and a listed app's Delete. `shown`: this surface shows them.
 */
export function DeployDialogs(props: {
  readonly actions: DeployActions;
  /** Another Project action runs. */
  readonly waits: boolean;
  readonly shown: boolean;
}): JSX.Element {
  const view = () => props.actions.view();
  const state = () => props.actions.state();
  const deleting = () => {
    const confirm = state().confirm;
    return confirm?.kind === "delete" ? confirm.deployId : null;
  };
  const deletingHost = held(
    () => view().rows.find((row) => row.deployId === deleting())?.host ?? null,
  );
  const resetting = () => {
    const confirm = state().confirm;
    return confirm?.kind === "reset" ? confirm.deployId : null;
  };
  const resettingHost = held(
    () => view().rows.find((row) => row.deployId === resetting())?.host ?? null,
  );
  return (
    <>
      <ConfirmDialog
        open={props.shown && state().confirm?.kind === "deploy"}
        title="Deploy to Cloudflare?"
        description={
          <div data-project-deploy-confirm="" class="space-y-2">
            <p>
              Continuing means you accept Cloudflare's{" "}
              {link(CLOUDFLARE_TERMS_URLS.termsOfService, "Terms of Service", "terms")} and{" "}
              {link(CLOUDFLARE_TERMS_URLS.privacyPolicy, "Privacy Policy", "privacy")}.
            </p>
            <p>{PUBLIC_TEXT}</p>
          </div>
        }
        action="Accept and deploy"
        actionMark="confirm-deploy"
        disabled={props.waits || !view().enabled}
        onConfirm={() => props.actions.confirm()}
        onCancel={() => props.actions.cancel()}
      />
      <ConfirmDialog
        open={props.shown && resetting() !== null}
        title={`Update ${resettingHost() ?? "the app"} and empty its database?`}
        description="The schema changed. The app's saved data will be deleted."
        action="Update and empty"
        destructive
        actionMark="confirm-update-deploy"
        disabled={props.waits || !view().enabled}
        onConfirm={() => props.actions.confirm()}
        onCancel={() => props.actions.cancel()}
      />
      <ConfirmDialog
        open={props.shown && deleting() !== null}
        title={`Delete ${deletingHost() ?? "the app"}?`}
        description="Deletes the Worker and its database; the link stops working."
        action="Delete"
        destructive
        actionMark="confirm-delete-deploy"
        disabled={props.waits || state().sending}
        onConfirm={() => props.actions.confirm()}
        onCancel={() => props.actions.cancel()}
      />
    </>
  );
}
