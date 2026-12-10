// The inspector's moves (§7.4 of the visual editor plan): the four keyboard moves as rows, each
// saying what the move does to the element's state or, not offered, why not; a move's definition
// mode; "Move to…" and its positions. Plans, reads and the gesture are the session's
// (`structure-inspector-session.ts`); the tree hands it Alt+Arrow and the destination click.
//
// The rows: full width, ghost, an icon, the name, the Alt shortcut at the end as a menu item's
// trailing shortcut, and the plan text as a muted second line; not offered at 0.6 (Q4).
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { Button } from "@karst/catalog";
import { For, Show } from "solid-js";

import { focusSoon, type FocusTarget, focusTarget } from "./helm-focus";
import { HelmIcon, type HelmIconName } from "./helm-icons";
import { ModeBar } from "./helm-mode-bar";
import { TitledSection } from "./settings-layout";
import { structureMoveModeTakenTextV1 } from "./structure-edit-plan";
import type {
  StructureInspectorSession,
  StructureLabelStateV1,
  StructureMoveLabelStateV1,
} from "./structure-inspector-session";
import {
  STRUCTURE_MOVE_NOTICE_TEXT,
  structureMoveRefusalTextV1,
  type StructureMoveIntentV1,
  type StructureMovePlanV1,
} from "./structure-move-plan";
import { STRUCTURE_POSITION_TEXT_V1 } from "./structure-palette";

interface MoveRowText {
  readonly text: string;
  readonly icon: HelmIconName;
  /** The tree's key for the move. */
  readonly key?: string;
  /** The key as shown at the row's end. */
  readonly keyText?: string;
}

const KEY_MOVES: readonly (MoveRowText & { readonly intent: StructureMoveIntentV1 })[] = [
  { intent: { kind: "up" }, text: "Up", icon: "arrow-up", key: "Alt+ArrowUp", keyText: "Alt ↑" },
  {
    intent: { kind: "down" },
    text: "Down",
    icon: "arrow-down",
    key: "Alt+ArrowDown",
    keyText: "Alt ↓",
  },
  {
    intent: { kind: "into" },
    text: "Into previous",
    icon: "corner-down-right",
    key: "Alt+ArrowRight",
    keyText: "Alt →",
  },
  {
    intent: { kind: "out" },
    text: "Out of parent",
    icon: "corner-up-left",
    key: "Alt+ArrowLeft",
    keyText: "Alt ←",
  },
];

const POSITIONS = (
  [
    ["first", "corner-down-right"],
    ["last", "corner-down-right"],
    ["before", "arrow-up"],
    ["after", "arrow-down"],
  ] as const
).map(([position, icon]) => ({
  position,
  icon,
  text: STRUCTURE_POSITION_TEXT_V1[position],
}));

/** Where the focus goes once a move mode's bar or Move to's bar ends with it. */
const MOVES_FOCUS = {
  definition: focusTarget(
    "[data-projection-inspector]",
    "[data-projection-moves] [data-projection-definition-button]",
  ),
  moveTo: focusTarget("[data-projection-inspector]", "[data-projection-move-to-start]"),
};

/** What a move row says under its name: the state notice when offered, else why it is not. */
function structureMovePlanTextV1(plan: StructureMovePlanV1): string {
  switch (plan.kind) {
    case "move":
      return STRUCTURE_MOVE_NOTICE_TEXT[plan.notice];
    case "checking":
      return "Checking…";
    case "needs-mode":
      return "It or where it lands renders in more than one place: take Edit definitions first.";
    case "not-offered":
      return structureMoveRefusalTextV1(plan);
  }
}

function MoveRow(props: {
  readonly session: StructureInspectorSession;
  readonly intent: StructureMoveIntentV1;
  readonly row: MoveRowText;
}): JSX.Element {
  const session = props.session;
  const plan = () => session.movePlan(props.intent);
  const ends = () => {
    const value = plan();
    return value?.kind === "needs-mode" ? value.ends : null;
  };
  return (
    <div class="grid gap-1">
      <Button
        type="button"
        variant="ghost"
        class="h-auto w-full justify-start gap-2 whitespace-normal p-2 text-left text-xs font-normal disabled:opacity-60 data-[disabled]:opacity-60"
        aria-keyshortcuts={props.row.key}
        disabled={session.blocked() !== null || plan()?.kind !== "move"}
        onClick={() => session.move(props.intent)}
      >
        <HelmIcon name={props.row.icon} class="size-4 shrink-0 self-start text-muted-foreground" />
        <span class="grid min-w-0 flex-1 gap-0.5">
          <span class="font-medium">{props.row.text}</span>
          <Show when={plan()}>
            {(value) => (
              <span
                class="break-words text-muted-foreground"
                data-projection-move-plan={value().kind}
              >
                {structureMovePlanTextV1(value())}
              </span>
            )}
          </Show>
        </span>
        <Show when={props.row.keyText}>
          {(text) => (
            <span class="shrink-0 self-start text-muted-foreground" aria-hidden="true">
              {text()}
            </span>
          )}
        </Show>
      </Button>
      <Show when={ends()}>
        {(value) => (
          <span class="px-8">
            <DefinitionModeButton
              label={session.moveLabel(value())}
              reading="Edit definitions: reading their uses…"
              disabled={session.blocked() !== null}
              next={focusTarget(
                "[data-projection-inspector]",
                "[data-projection-move-definitions] button",
              )}
              onClick={() => session.enterMoveMode(value())}
            />
          </span>
        )}
      </Show>
    </div>
  );
}

export function StructureMoves(props: {
  readonly session: StructureInspectorSession;
}): JSX.Element {
  const session = props.session;
  const moveTo = () => session.moveTo();
  const chosen = () => {
    const value = moveTo();
    return value?.phase === "chosen" ? value : null;
  };
  const tag = () => {
    const facts = session.facts();
    return facts.phase === "ready" ? `<${facts.reply.element.tag.tag}>` : "the element";
  };
  return (
    <Show when={session.movePlan({ kind: "up" }) !== null}>
      <TitledSection
        title="Move"
        data-projection-moves=""
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "Escape" && session.cancelMoveTo()) event.preventDefault();
        }}
      >
        <Show when={session.moveMode()}>
          {(mode) => (
            <ModeBar
              inset
              role="status"
              label="Moving between definitions"
              icon="move"
              title="Moving between definitions: every place they render changes."
              meta={structureMoveModeTakenTextV1(mode())}
              marks={{ "data-projection-move-definitions": "" }}
              back={MOVES_FOCUS.definition}
            >
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => session.leaveMoveMode()}
              >
                Done
              </Button>
            </ModeBar>
          )}
        </Show>
        <div class="grid">
          <For each={KEY_MOVES}>
            {(move) => <MoveRow session={session} intent={move.intent} row={move} />}
          </For>
        </div>
        <Show
          when={moveTo() !== null}
          fallback={
            <Button
              type="button"
              variant="ghost"
              class="h-auto w-full justify-start gap-2 p-2 text-left text-xs font-medium"
              disabled={session.blocked() !== null}
              data-projection-move-to-start=""
              onClick={() => session.startMoveTo()}
            >
              <HelmIcon name="move" class="size-4 shrink-0 text-muted-foreground" />
              Move to…
            </Button>
          }
        >
          {/* The hint to pick a row shows above the tree, where the choosing happens. */}
          <ModeBar
            inset
            label="Move to"
            icon="move"
            title={`Choose where to move ${tag()}`}
            marks={{ "data-projection-move-to": "" }}
            back={MOVES_FOCUS.moveTo}
          >
            <Button type="button" size="xs" variant="ghost" onClick={() => session.cancelMoveTo()}>
              Cancel
            </Button>
          </ModeBar>
          <Show when={chosen()}>
            {(value) => (
              <div class="grid">
                <p class="px-2 pb-1 text-xs font-medium">
                  To <span class="font-mono">{value().destination.label.text}</span>
                </p>
                <For each={POSITIONS}>
                  {(position) => (
                    <MoveRow
                      session={session}
                      intent={{
                        kind: "to",
                        destination: value().destination,
                        position: position.position,
                      }}
                      row={position}
                    />
                  )}
                </For>
              </div>
            )}
          </Show>
        </Show>
      </TitledSection>
    </Show>
  );
}

/**
 * Taking a definition mode: its static label ("Edit definition: Card, 2 uses") on a secondary button
 * that wraps, or that its uses are still being read. The element's, a move's and an insertion's mode
 * share it; the mode, once taken, shows as a `ModeBar`, whose Done takes the focus (`next`).
 */
export function DefinitionModeButton(props: {
  /** The label once its uses are read; null without one. */
  readonly label: StructureLabelStateV1 | StructureMoveLabelStateV1 | null;
  readonly reading: string;
  readonly disabled: boolean;
  readonly next: FocusTarget;
  readonly onClick: () => void;
}): JSX.Element {
  const text = () => (props.label?.phase === "ready" ? props.label.label.text : null);
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      class="h-auto min-h-8 w-fit max-w-full justify-start whitespace-normal py-1.5 text-left"
      disabled={props.disabled || text() === null}
      data-projection-definition-button=""
      onClick={() => {
        const from = document.activeElement;
        props.onClick();
        // Not when the mode let something else take the focus: typing on the page starts with it.
        focusSoon(() => {
          const now = document.activeElement;
          return now === null || now === document.body || now === from ? props.next() : null;
        });
      }}
    >
      <HelmIcon name="pencil" />
      {text() ?? props.reading}
    </Button>
  );
}
