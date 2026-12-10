// Deploy on a turn's card: the finished turn whose last save made the latest accepted revision
// offers Deploy, Update or Open for it (`turnDeployChoice`), over the document's shared project
// controls (`project-controls.ts`), so its runs, toasts and confirmations are Settings' own. Once
// a card first offers it, the panel holds the controls for its lifetime: a run started from a card
// stays followed, and an open confirmation is not unmounted with the card that opened it.

import type { JSX } from "@solidjs/web";
import {
  Button,
  ButtonGroup,
  ButtonGroupSeparator,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@karst/catalog";
import type { TurnRevisionActions } from "@karst/chat/turn-revision-actions";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
  untrack,
  type Accessor,
} from "solid-js";

import { turnDeployChoice, type TurnDeployAction, type TurnDeployChoice } from "./deploy-channel";
import { DeployDialogs } from "./deploy-panel";
import { NoteText } from "./diagnostic-text";
import { HelmIcon } from "./helm-icons";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { helmHistoryStatusSource } from "./history-channel";
import { pageProjectChannels, useProjectControls, type ProjectSurface } from "./project-controls";

export interface TurnDeploy {
  readonly actions: TurnRevisionActions;
  /**
   * Holds the project controls from the first card that offers Deploy, reads Deploy's status again
   * whenever the latest or served revision changes while such a card shows, and shows Deploy's
   * confirmations once the person used a card. Render it once.
   */
  readonly Surface: () => JSX.Element;
}

/** The chat's Deploy on turn cards; created in Helm's panel, which renders `Surface`. */
export function createTurnDeploy(): TurnDeploy {
  // The page channel replays its cached status at subscribe, inside this owned scope.
  const [latest, setLatest] = createSignal<string | null>(null, { ownedWrite: true });
  const [served, setServed] = createSignal<string | null>(null, { ownedWrite: true });
  onCleanup(
    helmHistoryStatusSource().subscribe((status) => {
      setLatest(status.latest?.acceptedRevisionId ?? null);
      setServed(status.served?.selector.acceptedRevisionId ?? null);
    }),
  );
  // Cards of the latest revision on screen; the first one mounts the surface.
  const [cards, setCards] = createSignal(0, { ownedWrite: true });
  const [wanted, setWanted] = createSignal(false, { ownedWrite: true });
  const [surface, setSurface] = createSignal<ProjectSurface | null>(null, { ownedWrite: true });

  const Surface = (): JSX.Element => (
    <Show when={wanted()}>
      <DeploySurface
        cards={cards}
        latest={latest}
        served={served}
        onSurface={(held) => setSurface(() => held)}
      />
    </Show>
  );

  const Latest = (props: {
    readonly revision: Accessor<string>;
    readonly children: (surface: ProjectSurface) => JSX.Element;
  }): JSX.Element => (
    <Show when={latest() === props.revision()}>
      <Counted onCount={(by) => setCards((count) => count + by)} onWant={() => setWanted(true)}>
        <Show when={surface()}>{(held) => props.children(held())}</Show>
      </Counted>
    </Show>
  );

  return {
    actions: {
      controls: (revision) => (
        <Latest revision={revision}>
          {(held) => <TurnDeployControls surface={held} revision={revision()} />}
        </Latest>
      ),
      status: (revision) => (
        <Latest revision={revision}>
          {(held) => <TurnDeployStatus surface={held} revision={revision()} />}
        </Latest>
      ),
    },
    Surface,
  };
}

/** Counts itself among the shown cards while mounted. */
function Counted(props: {
  readonly onCount: (by: 1 | -1) => void;
  readonly onWant: () => void;
  readonly children: JSX.Element;
}): JSX.Element {
  props.onCount(1);
  props.onWant();
  onCleanup(() => props.onCount(-1));
  return props.children;
}

function DeploySurface(props: {
  readonly cards: Accessor<number>;
  readonly latest: Accessor<string | null>;
  readonly served: Accessor<string | null>;
  readonly onSurface: (surface: ProjectSurface | null) => void;
}): JSX.Element {
  const controls = useProjectControls(document, pageProjectChannels);
  props.onSurface(controls);
  onCleanup(() => props.onSurface(null));
  const key = (): string => `${props.latest() ?? ""}|${props.served() ?? ""}`;
  // Controls this surface created read their status as they were created, at this key.
  let read = controls.created ? untrack(key) : null;
  createEffect(
    () => (props.cards() > 0 ? key() : null),
    (shown) => {
      if (shown === null || shown === read) return;
      read = shown;
      controls.deploy.refresh();
    },
  );
  return (
    <DeployDialogs
      actions={controls.deploy}
      waits={controls.project.busy()}
      shown={controls.ownsDialogs()}
    />
  );
}

/**
 * The choice as a memo that keeps its value while the next one is equal, so a status read or a
 * clock tick that changes nothing does not remount an open menu's items.
 */
function sameChoiceMemo(compute: () => TurnDeployChoice | null): Accessor<TurnDeployChoice | null> {
  return createMemo(compute, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
}

/** The action's label and the name assistive technology reads. */
function actionText(action: TurnDeployAction): { readonly label: string; readonly name: string } {
  switch (action.kind) {
    case "deploy":
      return { label: "Deploy", name: "Deploy" };
    case "update":
      return { label: "Update app", name: `Update ${action.host}` };
    case "open":
      return { label: "Open app", name: `Open ${action.host}` };
  }
}

/** Deploy, Update or Open, with the other actions in its menu. */
function TurnDeployControls(props: {
  readonly surface: ProjectSurface;
  readonly revision: string;
}): JSX.Element {
  const deploy = props.surface.deploy;
  const choice = sameChoiceMemo(() =>
    turnDeployChoice(deploy.state().reply, props.revision, deploy.now()),
  );
  const waits = (): boolean =>
    props.surface.project.busy() || deploy.state().sending || deploy.state().confirm !== null;
  const run = (action: TurnDeployAction): void => {
    props.surface.claim();
    if (action.kind === "deploy") deploy.ask();
    else if (action.kind === "update") deploy.update(action.deployId);
  };
  return (
    <Show when={choice()}>
      {(shown) => (
        <ButtonGroup aria-label="Deploy" data-turn-deploy="">
          <Show
            when={shown().primary.kind === "open" ? shown().primary : null}
            keyed
            fallback={
              <Button
                type="button"
                size="sm"
                variant="secondary"
                aria-label={actionText(shown().primary).name}
                title={actionText(shown().primary).name}
                disabled={waits() || shown().running}
                loading={shown().running || deploy.state().sending}
                data-page-action={`turn-${shown().primary.kind}`}
                onClick={() => run(shown().primary)}
              >
                {actionText(shown().primary).label}
              </Button>
            }
          >
            {(open: TurnDeployAction) => (
              <Button
                as="a"
                href={open.kind === "open" ? open.url : undefined}
                target="_blank"
                rel="noopener noreferrer"
                size="sm"
                variant="secondary"
                aria-label={actionText(open).name}
                title={actionText(open).name}
                data-page-action="turn-open"
              >
                {actionText(open).label}
              </Button>
            )}
          </Show>
          <Show when={shown().menu.length > 0}>
            <ButtonGroupSeparator />
            <DropdownMenu placement="bottom-end">
              <DropdownMenuTrigger
                as={Button}
                type="button"
                size="sm"
                variant="secondary"
                class="px-2"
                aria-label="Deploy options"
                data-page-action="turn-deploy-options"
                disabled={waits() || shown().running}
                // Open is a link, never busy: a run started from its menu spins here.
                loading={shown().running && shown().primary.kind === "open"}
              >
                <HelmIcon name="chevron-down" />
              </DropdownMenuTrigger>
              <DropdownMenuContent {...HELM_OVERLAY_MARKS}>
                <Show when={shown().primary.kind === "update" ? shown().primary : null} keyed>
                  {(update: TurnDeployAction) =>
                    update.kind === "update" ? (
                      <DropdownMenuLabel>{update.expires}</DropdownMenuLabel>
                    ) : null
                  }
                </Show>
                <For each={shown().menu}>
                  {(action) => (
                    <DropdownMenuItem
                      data-page-action={`turn-menu-${action.kind}`}
                      class={
                        action.kind === "update"
                          ? "h-auto flex-col items-start gap-0.5 py-[5px]"
                          : undefined
                      }
                      onSelect={() => run(action)}
                    >
                      <span>
                        {action.kind === "deploy" ? "New deploy" : actionText(action).name}
                      </span>
                      <Show when={action.kind === "update" ? action : null} keyed>
                        {(update: TurnDeployAction) =>
                          update.kind === "update" ? (
                            <span class="text-xs text-muted-foreground">{update.expires}</span>
                          ) : null
                        }
                      </Show>
                    </DropdownMenuItem>
                  )}
                </For>
              </DropdownMenuContent>
            </DropdownMenu>
          </Show>
        </ButtonGroup>
      )}
    </Show>
  );
}

/**
 * The running stage under the footer, or, while the chat holds Deploy's confirmations (the person
 * last used a card), why the last Deploy command was refused.
 */
function TurnDeployStatus(props: {
  readonly surface: ProjectSurface;
  readonly revision: string;
}): JSX.Element {
  const deploy = props.surface.deploy;
  const choice = sameChoiceMemo(() =>
    turnDeployChoice(deploy.state().reply, props.revision, deploy.now()),
  );
  return (
    <Show when={choice()}>
      {(shown) => (
        <Show
          when={shown().progress}
          fallback={
            // The controller is shared: a refusal shows here only after the person used a card.
            <Show when={props.surface.ownsDialogs() ? deploy.state().notice : null}>
              {(notice) => (
                <p
                  role="alert"
                  class="mt-1.5 text-end text-xs text-destructive"
                  data-turn-deploy-notice=""
                >
                  <NoteText note={notice()} />
                </p>
              )}
            </Show>
          }
        >
          {(progress) => (
            <p
              role="status"
              class="mt-1.5 text-end text-xs text-muted-foreground"
              data-turn-deploy-progress=""
            >
              {progress()}
            </p>
          )}
        </Show>
      )}
    </Show>
  );
}
