// The Structure view's inspector: the selected element's facts with literal editing, expression
// markers and their labelled replacement, the spread ask, content, the owning instance's slot form,
// why a control is disabled, render scope and definition mode; the last gesture's outcome. State
// and the write rules are `structure-inspector-session.ts`; the palette is `structure-palette-view.tsx`.
//
// A field commits on blur or Enter; each commit is one gesture, so one write. While a gesture is
// unsettled, or an agent's turn holds the writer, every control is disabled.
//
// A literal attribute or text field previews each input on the page when its slot is eligible
// (`structure-local-preview.ts`); Esc or a blur without a change ends the preview, and Esc also
// restores the saved value. A boolean toggle previews, commits and writes in one click.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  Badge,
  Button,
  Callout,
  CalloutContent,
  CalloutTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Spinner,
} from "@karst/catalog";
import { MisfitConfirm } from "@karst/chat/misfit-form";
import { OperationConfirmContext } from "@karst/chat/operation-confirmation";
import type {
  SourceTargetCatalogInstanceReadV1,
  TemplateLiteralJsonV1,
} from "@karst/authoring-surface/source-target-contract";
import { createSignal, For, Match, Show, Switch } from "solid-js";

import type { LocalLiteralValueV1 } from "@karst/nf-core";

import type {
  ApplicationElementAttributeV1,
  ApplicationElementFactsV1,
  ApplicationRenderScopeV1,
} from "../projection-protocol";
import { HelmIcon } from "./helm-icons";
import { focusIsIn, focusSoon, focusTarget, returnFocus } from "./helm-focus";
import { ModeBar } from "./helm-mode-bar";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { ListFailure, ListLoading } from "./list-status";
import { projectionConfirmationText } from "./projection-channel";
import {
  ProblemLine,
  PropertyField,
  PropertyRow,
  PropertySelect,
  PropertySwitch,
} from "./property-row";
import { RowCard, CardRow, TitledSection } from "./settings-layout";
import {
  structureChildKeyV1,
  structureChildListV1,
  structureChildMoveV1,
  structureChildSettleV1,
  structureDefinitionBannerTextV1,
  structureDefinitionShownV1,
  structureElementGateV1,
  structurePlaceGateV1,
  structurePlanProblemTextV1,
  type StructureChildListV1,
  type StructureEditPlanV1,
  type StructureElementIntentV1,
  type StructurePendingChildMoveV1,
  type StructureSlotIntentV1,
} from "./structure-edit-plan";
import {
  structureConfirmationReasonsOnlyV1,
  type StructureGestureInputV1,
  type StructureGestureStateV1,
} from "./structure-gesture";
import {
  STRUCTURE_INSPECTOR_BLOCK_TEXT,
  type StructureInspectorSession,
} from "./structure-inspector-session";
import {
  structureInstanceSlotRowsV1,
  structureSlotLiteralOfV1,
  type StructureInstanceSlotRowV1,
  type StructureListAppendChoiceV1,
  type StructureListAppendNeedsV1,
  type StructureListAppendV1,
  type StructureSlotControlV1,
  type StructureSlotLiteralV1,
  type StructureSlotReadOnlyReasonV1,
} from "./structure-instance-slots";
import {
  structureAttributeLiteralV1,
  structurePreviewProblemTextV1,
  structurePreviewValueV1,
  type StructurePreviewSourceV1,
  type StructurePreviewTargetV1,
} from "./structure-local-preview";
import { DefinitionModeButton, StructureMoves } from "./structure-move-view";
import { refText } from "./structure-palette";
import { StructurePalette } from "./structure-palette-view";

const SCOPE_TEXT = (scope: ApplicationRenderScopeV1): string => {
  if (scope.scope === "once") return "Renders once wherever its definition renders.";
  if (scope.scope === "repeated")
    return scope.reason === "loop"
      ? "Repeated: a loop renders it once per item."
      : "Repeated: its component, or one on the way to it, has several uses.";
  return `Not proven to render once (${scope.reason}).`;
};

const tagText = (facts: ApplicationElementFactsV1): string => `<${facts.tag.tag}>`;

/** The inspector, which takes the focus when nothing nearer can. */
const INSPECTOR = "[data-projection-inspector]";

/**
 * An ask's first control takes the focus once it shows (Q2): a field commits on blur, so the answer
 * is next. Not from outside the inspector: the person has gone on elsewhere.
 */
const focusFirst = (element: HTMLElement): void =>
  focusSoon(() =>
    focusIsIn(INSPECTOR)
      ? element.querySelector<HTMLElement>("button:not([disabled]), input:not([disabled]), select")
      : null,
  );

/**
 * An alert at the inspector's top (Q2): a title, its content and a row of answers. With `focus` its first answer takes the focus as it shows; when it goes
 * with the focus, the focus returns to what held it before it showed, else to the inspector.
 */
function TopAlert(props: {
  readonly variant: "warning" | "error";
  readonly role: "alert" | "status";
  readonly focus?: boolean;
  readonly marks?: Readonly<Record<string, string>>;
  readonly title: JSX.Element;
  readonly children?: JSX.Element;
  readonly actions: JSX.Element;
}): JSX.Element {
  const opener = document.activeElement;
  returnFocus(() =>
    opener instanceof HTMLElement &&
    opener !== document.body &&
    opener.isConnected &&
    !opener.matches(":disabled")
      ? opener
      : focusTarget(INSPECTOR)(),
  );
  return (
    <Callout variant={props.variant} role={props.role} {...props.marks}>
      <CalloutTitle class="break-words">{props.title}</CalloutTitle>
      {props.children}
      <div
        ref={props.focus ? focusFirst : undefined}
        class="flex flex-wrap items-center gap-2 pt-2"
      >
        {props.actions}
      </div>
    </Callout>
  );
}

/**
 * The last gesture: saving as a muted line with a spinner; an unknown outcome, a refusal with its
 * input kept, or a confirmation as an alert with its answers. An ask and Ask now take the focus
 * (Q2). A saved or unchanged gesture shows nothing: the field holds the saved value (Q1).
 */
function GestureStatus(props: { readonly session: StructureInspectorSession }): JSX.Element {
  const session = props.session;
  const at = <P extends StructureGestureStateV1["phase"]>(phase: P) => {
    const state = session.gesture();
    return state.phase === phase ? (state as Extract<StructureGestureStateV1, { phase: P }>) : null;
  };
  return (
    <Switch>
      <Match when={at("pending")}>
        {(state) => (
          <p
            class="flex items-center gap-1.5 text-xs text-muted-foreground"
            role="status"
            data-projection-gesture="pending"
          >
            <Spinner class="size-3.5" />
            Saving {state().gesture.what}…
          </p>
        )}
      </Match>
      <Match when={at("unknown")}>
        {(state) => (
          <TopAlert
            variant="warning"
            role="status"
            focus
            marks={{ "data-projection-gesture": "unknown" }}
            title={`${state().gesture.what}: the outcome is not known yet.`}
            actions={
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  loading={state().sending}
                  onClick={() => session.retryNow()}
                >
                  Ask now
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={state().sending}
                  title="Stop asking. The change may have saved; the graph shows what did."
                  onClick={() => session.discard()}
                >
                  Stop asking
                </Button>
              </>
            }
          >
            <CalloutContent class="break-words">{state().message}</CalloutContent>
          </TopAlert>
        )}
      </Match>
      <Match when={at("refused")}>
        {(state) => (
          <TopAlert
            variant="error"
            role="alert"
            marks={{ "data-projection-gesture": "refused" }}
            title={`${state().gesture.what}: nothing was saved.`}
            actions={
              <Button type="button" size="sm" variant="ghost" onClick={() => session.cancel()}>
                Cancel
              </Button>
            }
          >
            <CalloutContent class="break-words">
              {state().message}
              <Show when={state().stale}>
                {" "}
                The application changed; the selection follows it. Your input is kept: commit it
                again to save.
              </Show>
            </CalloutContent>
          </TopAlert>
        )}
      </Match>
      <Match when={at("confirm")}>
        {(state) => {
          const confirmation = () => state().confirmation;
          const reasonsOnly = () => structureConfirmationReasonsOnlyV1(confirmation());
          return (
            <TopAlert
              variant="warning"
              role="alert"
              focus
              marks={{ "data-projection-gesture": "confirm" }}
              title={`${state().gesture.what}: ${projectionConfirmationText(confirmation())}.`}
              actions={
                <>
                  <Show when={reasonsOnly()}>
                    <Button
                      type="button"
                      size="sm"
                      disabled={session.locked()}
                      loading={state().confirming}
                      onClick={() => session.confirmReasons()}
                    >
                      Confirm and save
                    </Button>
                  </Show>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={state().confirming}
                    onClick={() => session.cancel()}
                  >
                    Cancel
                  </Button>
                </>
              }
            >
              <Show when={!reasonsOnly()}>
                <CalloutContent class="pt-1">
                  <OperationConfirmContext value={() => session.confirmOperation()}>
                    <MisfitConfirm
                      disabled={session.locked()}
                      pending={{
                        operationId: confirmation().operationId,
                        reasons: confirmation().reasons,
                        misfits: confirmation().misfits ?? [],
                        renameQuestions: confirmation().renameQuestions ?? [],
                        ...(confirmation().renames === undefined
                          ? {}
                          : { renames: confirmation().renames! }),
                      }}
                    />
                  </OperationConfirmContext>
                </CalloutContent>
              </Show>
            </TopAlert>
          );
        }}
      </Match>
    </Switch>
  );
}

/**
 * One committed text field: shows the draft while there is one, else `value`; Enter or blur
 * commits a changed value. With `preview`, each input previews (`previewInput`); Esc, or a blur
 * without a change, ends it, and Esc drops the draft. In a row's value column by default; `class`
 * gives it another look.
 */
function CommitField(props: {
  readonly session: StructureInspectorSession;
  readonly field: string;
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly placeholder?: string | undefined;
  readonly preview?: StructurePreviewSourceV1;
  readonly class?: string;
  readonly ref?: (element: HTMLInputElement) => void;
  /** Esc after the field's own handling. */
  readonly onEscape?: () => void;
  readonly commit: (text: string) => void;
}): JSX.Element {
  const session = props.session;
  const shown = (): string => {
    const draft = session.draft(props.field);
    return typeof draft === "string" ? draft : props.value;
  };
  const commit = (): void => {
    const draft = session.draft(props.field);
    if (props.disabled || typeof draft !== "string" || draft === props.value) {
      if (props.preview !== undefined) session.previewEnd(props.field);
      return;
    }
    props.commit(draft);
  };
  return (
    <PropertyField
      label={props.label}
      value={shown()}
      onChange={(text) => {
        session.setDraft(props.field, text);
        if (props.preview !== undefined) session.previewInput(props.field, props.preview, text);
      }}
      disabled={props.disabled}
      placeholder={props.placeholder}
      {...(props.class === undefined ? {} : { class: props.class })}
      {...(props.ref === undefined ? {} : { ref: props.ref })}
      marks={{ "data-projection-field": props.field }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        else if (event.key === "Escape") {
          if (props.preview !== undefined) {
            session.previewEnd(props.field);
            session.setDraft(props.field, undefined);
          }
          props.onEscape?.();
        }
      }}
    />
  );
}
/** What an element edit hands a candidate: the value it saves, and a toggle's slot to open. */
interface PreviewCommit {
  readonly value: LocalLiteralValueV1 | null;
  readonly open?: StructurePreviewTargetV1;
}

/** An element edit; its plan, or null when nothing was planned. */
type ElementEdit = (
  field: string,
  what: string,
  input: TemplateLiteralJsonV1,
  intents: readonly StructureElementIntentV1[],
  preview?: PreviewCommit,
) => StructureEditPlanV1 | null;

/**
 * An edit's plan, handed to the inspector's top: why it sent nothing, or the spread ask whose
 * `agree` sends it again. Returns the plan.
 */
type PlanReport = (
  plan: StructureEditPlanV1 | null,
  agree?: () => void,
) => StructureEditPlanV1 | null;

/**
 * An attribute's "…" menu, shown on the row's hover or focus by opacity, so it stays in the Tab
 * order. Replace with text hands the focus to its field (`replaced`) instead of back to the menu's
 * trigger.
 */
function AttributeMenu(props: {
  readonly name: string;
  readonly disabled: boolean;
  readonly replace?: (() => void) | undefined;
  readonly replaced: () => HTMLElement | undefined;
  readonly remove: () => void;
}): JSX.Element {
  let replacing = false;
  return (
    <DropdownMenu placement="bottom-end">
      <DropdownMenuTrigger
        as={Button}
        size="icon-xs"
        variant="ghost"
        class="text-muted-foreground opacity-0 transition-opacity duration-120 ease-out hover:text-foreground focus-visible:opacity-100 data-[expanded]:opacity-100 group-hover/property:opacity-100 group-focus-within/property:opacity-100 disabled:opacity-0"
        aria-label={`More actions for ${props.name}`}
        disabled={props.disabled}
      >
        <HelmIcon name="ellipsis" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        {...HELM_OVERLAY_MARKS}
        onCloseAutoFocus={(event: Event) => {
          if (!replacing) return;
          replacing = false;
          event.preventDefault();
          // Kobalte focuses the trigger synchronously after this handler even when prevented; the task
          // `focusSoon` queues runs after that callback, so the field wins. Recheck on a Kobalte upgrade.
          focusSoon(props.replaced);
        }}
      >
        <Show when={props.replace}>
          {(replace) => (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  replacing = true;
                  replace()();
                }}
              >
                Replace with text
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
        </Show>
        <DropdownMenuItem
          class="text-destructive focus:bg-destructive/16 focus:text-destructive"
          onSelect={() => props.remove()}
        >
          Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AttributeRow(props: {
  readonly session: StructureInspectorSession;
  readonly facts: ApplicationElementFactsV1;
  readonly attribute: ApplicationElementAttributeV1;
  readonly disabled: boolean;
  readonly edit: ElementEdit;
}): JSX.Element {
  const attribute = () => props.attribute;
  const what = () => `${attribute().name} of ${tagText(props.facts)}`;
  const [replacing, setReplacing] = createSignal(false);
  const expression = () => attribute().value === "expression";
  let replaceField: HTMLInputElement | undefined;
  return (
    <PropertyRow
      name={attribute().name}
      disabled={props.disabled}
      marks={{ "data-projection-attribute": attribute().name }}
      actions={
        <AttributeMenu
          name={attribute().name}
          disabled={props.disabled}
          replace={expression() ? () => setReplacing(true) : undefined}
          replaced={() => replaceField}
          remove={() =>
            props.edit(`remove:${attribute().name}`, what(), null, [
              { kind: "attribute.remove", name: attribute().name },
            ])
          }
        />
      }
      below={
        <>
          <Show when={attribute().spreadAfter}>
            <p class="text-muted-foreground">
              A spread follows this attribute and may override it.
            </p>
          </Show>
          <Show when={replacing() && expression()}>
            <CommitField
              session={props.session}
              field={`replace:${attribute().name}`}
              label={`Text replacing ${attribute().name}`}
              value=""
              disabled={props.disabled}
              placeholder="Text that replaces the expression"
              class="h-8 text-xs"
              ref={(element) => (replaceField = element)}
              onEscape={() => setReplacing(false)}
              commit={(next) =>
                props.edit(
                  `replace:${attribute().name}`,
                  `${what()} (replacing its expression)`,
                  next,
                  [
                    {
                      kind: "attribute.replace-expression",
                      name: attribute().name,
                      value: { kind: "string", text: next },
                    },
                  ],
                )
              }
            />
          </Show>
        </>
      }
    >
      <Show when={attribute()} keyed>
        {(value) => {
          if (value.value === "expression")
            return (
              <>
                <span
                  class="min-w-0 truncate font-mono text-muted-foreground"
                  data-projection-expression=""
                  title="An expression: its source is not shown here"
                >
                  {"{…}"}
                </span>
                <Badge variant="outline">expression</Badge>
              </>
            );
          if (value.value === "boolean")
            return (
              <PropertySwitch
                label={value.name}
                checked={value.boolean}
                disabled={props.disabled}
                marks={{ "data-projection-field": `attribute:${value.name}` }}
                onChange={() => {
                  const next = {
                    kind: "boolean",
                    boolean: !value.boolean,
                  } as const;
                  props.edit(
                    `attribute:${value.name}`,
                    what(),
                    !value.boolean,
                    [{ kind: "attribute.set", name: value.name, value: next }],
                    {
                      value: next,
                      open: { kind: "attribute", name: value.name },
                    },
                  );
                }}
              />
            );
          const text = value.value === "string" ? value.text : String(value.number);
          const source: StructurePreviewSourceV1 = { kind: "attribute", attribute: value };
          return (
            <CommitField
              session={props.session}
              field={`attribute:${value.name}`}
              label={value.name}
              value={text}
              disabled={props.disabled}
              preview={source}
              commit={(next) => {
                const literal = structureAttributeLiteralV1(value, next);
                if (literal === null) props.session.previewEnd(`attribute:${value.name}`);
                else
                  props.edit(
                    `attribute:${value.name}`,
                    what(),
                    next,
                    [{ kind: "attribute.set", name: value.name, value: literal }],
                    { value: structurePreviewValueV1(source, next) },
                  );
              }}
            />
          );
        }}
      </Show>
    </PropertyRow>
  );
}

/**
 * A new attribute: a name and a value in one row; Enter in the value commits and closes the row
 * once the edit is sent or asks; Esc closes it and returns focus to the Add button.
 */
function NewAttributeRow(props: {
  readonly session: StructureInspectorSession;
  readonly facts: ApplicationElementFactsV1;
  readonly disabled: boolean;
  readonly edit: ElementEdit;
  readonly close: () => void;
}): JSX.Element {
  const [name, setName] = createSignal("");
  const field = () => `attribute:${name().trim()}`;
  return (
    <PropertyRow
      name={
        <PropertyField
          label="New attribute name"
          value={name()}
          onChange={setName}
          disabled={props.disabled}
          placeholder="name"
          mono
          ref={(element) => queueMicrotask(() => element.focus())}
          onKeyDown={(event) => {
            if (event.key === "Escape") props.close();
          }}
        />
      }
      hint="New attribute"
      disabled={props.disabled}
    >
      <CommitField
        session={props.session}
        field={field()}
        label="New attribute value"
        value=""
        disabled={props.disabled || name().trim() === ""}
        placeholder="text value"
        onEscape={() => props.close()}
        commit={(next) => {
          const plan = props.edit(field(), `${name().trim()} of ${tagText(props.facts)}`, next, [
            {
              kind: "attribute.set",
              name: name().trim(),
              value: { kind: "string", text: next },
            },
          ]);
          if (plan?.kind === "write" || plan?.kind === "ask") props.close();
        }}
      />
    </PropertyRow>
  );
}

/** A spread may supply or override the names: the person agrees before the write. */
interface SpreadAsk {
  readonly names: readonly string[];
  readonly agree: () => void;
}

/** The element's own attributes and content; why an edit sent nothing, or its ask, goes to `report`. */
function ElementForm(props: {
  readonly session: StructureInspectorSession;
  readonly facts: ApplicationElementFactsV1;
  readonly report: PlanReport;
}): JSX.Element {
  const session = props.session;
  const facts = () => props.facts;
  const gate = () => structureElementGateV1(facts(), session.mode());
  const disabled = () => session.blocked() !== null || gate().kind === "disabled";
  const [adding, setAdding] = createSignal(false);
  let addButton: HTMLButtonElement | undefined;
  const edit = (
    field: string,
    what: string,
    input: TemplateLiteralJsonV1,
    intents: readonly StructureElementIntentV1[],
    preview?: PreviewCommit,
    spreadConfirmed = false,
  ): StructureEditPlanV1 | null =>
    props.report(
      session.editElement({
        field,
        what,
        input,
        intents,
        spreadConfirmed,
        ...(preview === undefined ? {} : { preview }),
      }),
      () => edit(field, what, input, intents, preview, true),
    );
  const content = () => facts().content;
  return (
    <>
      <TitledSection
        title="Attributes"
        description={
          facts().spread ? (
            <span data-projection-spread="">
              This element spreads props, which may supply or override any attribute; a change asks
              first.
            </span>
          ) : undefined
        }
        actions={
          <IconButton
            ref={(element: HTMLButtonElement) => (addButton = element)}
            label="Add attribute"
            size="icon-xs"
            variant="ghost"
            tooltipMarks={HELM_OVERLAY_MARKS}
            disabled={disabled()}
            aria-expanded={adding() ? "true" : "false"}
            onClick={() => setAdding(true)}
          >
            <HelmIcon name="plus" />
          </IconButton>
        }
      >
        <div class="grid">
          <For
            each={facts().attributes}
            fallback={<p class="px-2 text-xs text-muted-foreground">None.</p>}
          >
            {(attribute) => (
              <AttributeRow
                session={session}
                facts={facts()}
                attribute={attribute}
                disabled={disabled()}
                edit={edit}
              />
            )}
          </For>
          <Show when={adding()}>
            <NewAttributeRow
              session={session}
              facts={facts()}
              disabled={disabled()}
              edit={edit}
              close={() => {
                setAdding(false);
                addButton?.focus();
              }}
            />
          </Show>
        </div>
      </TitledSection>
      <TitledSection title="Content">
        <Show
          when={content().kind !== "other"}
          fallback={
            <p class="px-2 text-xs text-muted-foreground">
              Elements or expressions; not edited here.
            </p>
          }
        >
          {/* Text until pointed at or focused. */}
          <CommitField
            session={session}
            field="content"
            label="Text content"
            value={content().kind === "text" ? (content() as { text: string }).text : ""}
            placeholder="Add text"
            disabled={disabled()}
            preview={{ kind: "content" }}
            class="h-8 border-transparent bg-transparent px-2 hover:border-border hover:bg-card focus-visible:border-border focus-visible:bg-card disabled:hover:border-transparent disabled:hover:bg-transparent"
            commit={(next) =>
              edit(
                "content",
                `Text of ${tagText(facts())}`,
                next,
                [{ kind: "content.set", text: next }],
                { value: structurePreviewValueV1({ kind: "content" }, next) },
              )
            }
          />
        </Show>
      </TitledSection>
    </>
  );
}

/** A free value's text typed like the value it replaces: a parameter keeps its JSON type. */
const typedLike = (
  before: string | number | boolean,
  text: string,
): string | number | boolean | null => {
  if (typeof before === "number") {
    const number = Number(text);
    return text.trim() === "" || Number.isNaN(number) ? null : number;
  }
  if (typeof before === "boolean") return text === "true" ? true : text === "false" ? false : null;
  return text;
};

const READ_ONLY_TEXT: Readonly<Record<StructureSlotReadOnlyReasonV1, string>> = {
  child: "children; not edited here",
  recorded: "not edited here",
  structured: "a structured value; not edited here",
  waiting: "waits for an upstream slot",
  "slot-kind": "not edited here",
};

/** One slot row's control: a committed text field, a choice, or why it is read-only. */
function SlotControl(props: {
  readonly session: StructureInspectorSession;
  readonly id: string;
  readonly row: StructureInstanceSlotRowV1;
  readonly disabled: boolean;
  readonly commit: (slot: string, input: string, value: StructureSlotLiteralV1) => void;
}): JSX.Element {
  const field = () => `slot:${props.id}:${props.row.id}`;
  const control = () => props.row.control;
  return (
    <Switch>
      <Match when={control().kind === "read-only" ? control() : null}>
        {(readOnly) => {
          const why = readOnly() as Extract<StructureSlotControlV1, { kind: "read-only" }>;
          return (
            <span class="min-w-0 truncate text-muted-foreground">
              {why.reason === "waiting" && why.waitingFor !== undefined
                ? `waits for ${why.waitingFor.join(", ")}`
                : `${why.of}; ${READ_ONLY_TEXT[why.reason]}`}
            </span>
          );
        }}
      </Match>
      <Match when={control().kind === "choose" ? control() : null}>
        {(choose) => {
          const options = () =>
            (choose() as Extract<StructureSlotControlV1, { kind: "choose" }>).choices.map(
              (value) => ({ key: String(value), value }),
            );
          return (
            <PropertySelect
              label={`Slot ${props.row.id}`}
              options={options()}
              value={options().find((option) => option.value === props.row.value) ?? null}
              disabled={props.disabled}
              marks={{ "data-projection-field": field() }}
              onChange={(option) => {
                if (option !== null && option.value !== props.row.value)
                  props.commit(props.row.id, option.key, option.value);
              }}
            />
          );
        }}
      </Match>
      <Match when={control().kind === "text" ? control() : null}>
        {(text) => (
          <CommitField
            session={props.session}
            field={field()}
            label={`Slot ${props.row.id}`}
            value={props.row.value === undefined ? "" : String(props.row.value)}
            placeholder={props.row.value === undefined ? "not filled" : undefined}
            disabled={props.disabled}
            commit={(next) => {
              const value = structureSlotLiteralOfV1(text(), next);
              if (value !== null) props.commit(props.row.id, next, value);
            }}
          />
        )}
      </Match>
    </Switch>
  );
}

const needsText = (needs: readonly StructureListAppendNeedsV1[]): string =>
  needs
    .map(({ template, slots }) => `${refText(template)} needs ${slots.join(", ")}`)
    .concat("not added here")
    .join("; ");

/**
 * Why a list has no append control, in one line; null when another line says it: the inspector's
 * block, or the list's own reason, which the children's notice shows.
 */
function listAppendWhyText(
  offer: Extract<StructureListAppendV1, { readonly offered: false }>,
  list: StructureChildListV1,
): string | null {
  const { why } = offer;
  switch (why.reason) {
    case "blocked":
    case "unread":
      return null;
    case "basis-differs":
      return "The page runs another revision than the one shown here, so no child is added.";
    case "plan":
      return list.disabled?.reason === why.plan.reason
        ? null
        : structurePlanProblemTextV1(why.plan);
    case "waiting":
      return `Adding a child waits for ${why.waitingFor.join(", ")}.`;
    case "no-candidate":
      return "This slot lists no template to add.";
    case "needs-values":
      return `${needsText(why.needs)}.`;
  }
}

/**
 * The append control: one template is a ghost "Add <template>"; several are a menu of templates. A press is one gesture.
 */
function ChildAppend(props: {
  readonly list: StructureChildListV1;
  readonly offer: StructureListAppendV1;
  readonly add: (choice: StructureListAppendChoiceV1) => void;
}): JSX.Element {
  const offered = () => (props.offer.offered ? props.offer : null);
  const why = () =>
    props.offer.offered
      ? null
      : listAppendWhyText(
          props.offer as Extract<StructureListAppendV1, { readonly offered: false }>,
          props.list,
        );
  const note = "break-words px-2 text-xs text-muted-foreground";
  return (
    <Show
      when={offered()}
      fallback={<Show when={why()}>{(text) => <p class={note}>{text()}</p>}</Show>}
    >
      {(offer) => (
        <>
          <Show
            when={offer().choices.length === 1 ? offer().choices[0] : null}
            fallback={
              <DropdownMenu placement="bottom-start">
                <DropdownMenuTrigger as={Button} size="xs" variant="ghost" class="w-fit">
                  <HelmIcon name="plus" />
                  Add a child
                  <HelmIcon name="chevron-down" />
                </DropdownMenuTrigger>
                <DropdownMenuContent {...HELM_OVERLAY_MARKS}>
                  <For each={offer().choices}>
                    {(choice) => (
                      <DropdownMenuItem onSelect={() => props.add(choice)}>
                        {refText(choice.template)}
                      </DropdownMenuItem>
                    )}
                  </For>
                </DropdownMenuContent>
              </DropdownMenu>
            }
          >
            {(only) => (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                class="w-fit"
                onClick={() => props.add(only())}
              >
                <HelmIcon name="plus" />
                Add {refText(only().template)}
              </Button>
            )}
          </Show>
          <Show when={offer().needs.length > 0}>
            <p class={note}>{needsText(offer().needs)}.</p>
          </Show>
        </>
      )}
    </Show>
  );
}

/**
 * Reorders as the inspector tracks them: a child row is drawn anew when the save is read back, so
 * the moved child's row takes the focus there and its new place is announced. A key that does not move a child says why.
 */
interface ChildMoves {
  sent(move: StructurePendingChildMoveV1): void;
  drawn(
    row: HTMLElement,
    at: {
      readonly id: string;
      readonly slot: string;
      readonly key: string;
      readonly index: number;
    },
    count: number,
  ): void;
  say(text: string): void;
}

/**
 * A child-list slot's keyed children and the append control: each child is a focusable row that
 * Alt+ArrowUp and Alt+ArrowDown move, with up and down buttons on hover or focus. A move is a write, so the row
 * moves when the save lands (`ChildMoves`). Each child keeps its key and stays in the list, so its
 * members pair across the save; why the list does not move shows in place of the notice.
 */
function ChildList(props: {
  readonly id: string;
  readonly slot: string;
  readonly list: StructureChildListV1;
  /** The inspector's block, as text. */
  readonly blocked: string | null;
  readonly moves: ChildMoves;
  readonly move: (key: string, index: number, direction: "up" | "down") => void;
  readonly offer: StructureListAppendV1;
  readonly add: (choice: StructureListAppendChoiceV1) => void;
}): JSX.Element {
  const why = () =>
    props.list.disabled === undefined ? null : structurePlanProblemTextV1(props.list.disabled);
  const count = () => props.list.children.length;
  return (
    <div class="grid min-w-0 gap-1">
      <div class="grid">
        <For each={props.list.children} keyed={(child) => child.key}>
          {(child, index) => (
            <div
              ref={(row: HTMLElement) =>
                props.moves.drawn(
                  row,
                  {
                    id: props.id,
                    slot: props.slot,
                    key: child().key,
                    index: index(),
                  },
                  count(),
                )
              }
              tabindex="0"
              role="group"
              aria-label={`${child().key}, ${child().item}, position ${index() + 1} of ${count()}`}
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              data-projection-child={child().key}
              class="group/child flex h-8 min-w-0 items-center gap-1 rounded-md px-2 transition-colors duration-120 ease-out hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              onKeyDown={(event: KeyboardEvent) => {
                const step = structureChildKeyV1({
                  key: event.key,
                  altKey: event.altKey,
                  onRow: event.target === event.currentTarget,
                  list: props.list,
                  child: child(),
                  blocked: props.blocked,
                });
                if (step === null) return;
                event.preventDefault();
                if (step.kind === "move") props.move(child().key, index(), step.direction);
                else props.moves.say(step.text);
              }}
            >
              <span class="min-w-0 flex-1 truncate font-mono" title={child().item}>
                {child().key} <span class="text-muted-foreground">· {child().item}</span>
              </span>
              {/* The buttons show on the row's hover or focus; a disabled one keeps its own dimming. */}
              <span class="flex opacity-0 transition-opacity duration-120 ease-out group-hover/child:opacity-100 group-focus-within/child:opacity-100">
                <For each={["up", "down"] as const}>
                  {(direction) => (
                    <IconButton
                      label={`Move ${child().key} ${direction} (Alt+Arrow${direction === "up" ? "Up" : "Down"})`}
                      size="icon-xs"
                      variant="ghost"
                      tooltipMarks={HELM_OVERLAY_MARKS}
                      disabled={
                        structureChildMoveV1(props.list, child(), direction, props.blocked).kind !==
                        "move"
                      }
                      onClick={() => props.move(child().key, index(), direction)}
                    >
                      <HelmIcon name={direction === "up" ? "arrow-up" : "arrow-down"} />
                    </IconButton>
                  )}
                </For>
              </span>
            </div>
          )}
        </For>
      </div>
      <Show
        when={why()}
        fallback={
          <Show when={count() > 1}>
            <p class="px-2 text-xs text-muted-foreground">
              Each child keeps its key and stays in this list, so it usually keeps its state.
            </p>
          </Show>
        }
      >
        {(text) => <p class="break-words px-2 text-xs text-muted-foreground">{text()}</p>}
      </Show>
      <ChildAppend list={props.list} offer={props.offer} add={props.add} />
    </div>
  );
}

/**
 * The slots of an instance owning `facts`, as one card: its header, an assembly part's parameters
 * and Override switch, and its slot rows. Where the element does not render once, they wait for
 * definition mode too. Why an edit sent nothing goes to `report`.
 */
function InstanceForm(props: {
  readonly session: StructureInspectorSession;
  readonly id: string;
  readonly facts: ApplicationElementFactsV1;
  readonly report: PlanReport;
  readonly moves: ChildMoves;
}): JSX.Element {
  const session = props.session;
  const read = () => session.instance(props.id);
  const [override, setOverride] = createSignal(false);
  const disabled = () =>
    session.blocked() !== null ||
    structurePlaceGateV1(props.facts, session.mode()).kind === "disabled";
  const blocked = () => {
    const block = session.blocked();
    return block === null ? null : STRUCTURE_INSPECTOR_BLOCK_TEXT[block];
  };
  return (
    <RowCard data-projection-instance={props.id}>
      <Show when={read()} keyed>
        {(state) => {
          if (state.phase === "loading")
            return (
              <div class="p-3">
                <ListLoading label={`Reading instance ${props.id}`} rows={2} size="sm" />
              </div>
            );
          if (state.phase === "failed")
            return <ProblemLine class="px-4 py-3">{state.message}</ProblemLine>;
          const instance: SourceTargetCatalogInstanceReadV1 = state.value;
          const rows = () => {
            const template = session.template(props.id);
            return structureInstanceSlotRowsV1(
              instance,
              template?.phase === "ready" ? template.value.slots : undefined,
            );
          };
          const part = instance.assembly;
          const editSlot = (
            slot: string,
            what: string,
            input: StructureGestureInputV1,
            intent: StructureSlotIntentV1,
          ): StructureEditPlanV1 | null =>
            props.report(
              session.editInstance({
                field: `slot:${props.id}:${slot}`,
                what: `${what} of ${props.id}`,
                input,
                id: props.id,
                intents: [intent],
                override: override(),
              }),
            );
          const commit = (slot: string, input: string, value: StructureSlotLiteralV1): void => {
            editSlot(slot, `Slot ${slot}`, input, {
              kind: "slot.set",
              slot,
              value: { kind: "literal", value },
            });
          };
          return (
            <>
              <CardRow
                size="compact"
                title={
                  <>
                    Instance <span class="font-mono">{instance.record.id}</span>{" "}
                    <span class="font-normal text-muted-foreground">
                      {String(instance.record.item)}
                    </span>
                  </>
                }
                description="A template instance owns this element: its slots change it."
              />
              <Show when={part}>
                {(assembly) => (
                  <>
                    <div class="grid px-2 py-1">
                      <AssemblyParams session={session} id={assembly().id} disabled={disabled()} />
                    </div>
                    <CardRow
                      size="compact"
                      title="Override this part"
                      description={
                        <>
                          Part <span class="font-mono">{assembly().part}</span> of assembly{" "}
                          <span class="font-mono">{assembly().id}</span>: its parameters change
                          every part. Override to edit this part's slots alone; the assembly records
                          the part as overridden.
                        </>
                      }
                    >
                      <PropertySwitch
                        label="Override this part"
                        checked={override()}
                        onChange={setOverride}
                      />
                    </CardRow>
                  </>
                )}
              </Show>
              <div class="grid px-2 py-1">
                <For each={rows()} keyed={(row) => row.id}>
                  {(row) => {
                    const childList = () =>
                      row().control.kind === "read-only" &&
                      (row().control as { of: string }).of === "child-list";
                    const locked = () => disabled() || (part !== undefined && !override());
                    return (
                      <PropertyRow
                        name={row().id}
                        mark={row().required === false ? "optional" : undefined}
                        disabled={!childList() && locked()}
                        marks={{ "data-projection-slot": row().id }}
                        below={
                          <Show when={childList()}>
                            <ChildList
                              id={props.id}
                              slot={row().id}
                              list={structureChildListV1({
                                facts: props.facts,
                                mode: session.mode(),
                                instance,
                                slot: row().id,
                                override: override(),
                              })}
                              blocked={blocked()}
                              moves={props.moves}
                              move={(key, index, direction) => {
                                const field = `slot:${props.id}:${row().id}`;
                                const plan = editSlot(
                                  row().id,
                                  `Order of slot ${row().id}`,
                                  { key, direction },
                                  { kind: "slot.reorder", slot: row().id, key, direction },
                                );
                                if (plan?.kind === "write")
                                  props.moves.sent({
                                    id: props.id,
                                    slot: row().id,
                                    key,
                                    at: index,
                                    field,
                                  });
                              }}
                              offer={session.listAppend({
                                id: props.id,
                                slot: row().id,
                                override: override(),
                              })}
                              add={(choice) =>
                                editSlot(
                                  row().id,
                                  `New ${refText(choice.template)} in slot ${row().id}`,
                                  { append: refText(choice.template) },
                                  choice.intent,
                                )
                              }
                            />
                          </Show>
                        }
                      >
                        <Show
                          when={!childList()}
                          fallback={<span class="text-muted-foreground">children</span>}
                        >
                          <SlotControl
                            session={session}
                            id={props.id}
                            row={row()}
                            disabled={locked()}
                            commit={commit}
                          />
                        </Show>
                      </PropertyRow>
                    );
                  }}
                </For>
              </div>
            </>
          );
        }}
      </Show>
    </RowCard>
  );
}

function AssemblyParams(props: {
  readonly session: StructureInspectorSession;
  readonly id: string;
  readonly disabled: boolean;
}): JSX.Element {
  const session = props.session;
  const read = () => session.assembly(props.id);
  return (
    <Show when={read()} keyed>
      {(state) => {
        if (state.phase === "loading")
          return <ListLoading label={`Reading assembly ${props.id}`} rows={2} size="sm" />;
        if (state.phase === "failed")
          return <ProblemLine class="px-2">{state.message}</ProblemLine>;
        return (
          <For each={Object.entries(state.value.params)}>
            {([name, value]) => (
              <PropertyRow
                name={name}
                disabled={props.disabled}
                marks={{ "data-projection-param": name }}
              >
                <Show
                  when={
                    typeof value === "string" ||
                    typeof value === "number" ||
                    typeof value === "boolean"
                  }
                  fallback={
                    <span class="min-w-0 truncate font-mono text-muted-foreground">
                      {JSON.stringify(value)}
                    </span>
                  }
                >
                  <CommitField
                    session={session}
                    field={`param:${props.id}:${name}`}
                    label={`Parameter ${name}`}
                    value={String(value as string | number | boolean)}
                    disabled={props.disabled}
                    commit={(next) => {
                      const typed = typedLike(value as string | number | boolean, next);
                      if (typed !== null)
                        session.editAssembly({
                          field: `param:${props.id}:${name}`,
                          what: `Parameter ${name} of ${props.id}`,
                          input: next,
                          id: props.id,
                          params: { [name]: typed },
                        });
                    }}
                  />
                </Show>
              </PropertyRow>
            )}
          </For>
        );
      }}
    </Show>
  );
}

/** Where the focus goes once definition mode's bar ends with it: the button that takes it again. */
const DEFINITION_BUTTON = focusTarget(
  INSPECTOR,
  "[data-projection-facts] [data-projection-definition-button]",
  "[data-projection-palette-form] [data-projection-definition-button]",
);

/** The element's title, kind, path and render scope, and the definition mode's button while it is needed. */
function FactsHeader(props: {
  readonly session: StructureInspectorSession;
  readonly element: ApplicationElementFactsV1;
}): JSX.Element {
  const session = props.session;
  const element = () => props.element;
  const path = () => {
    const tag = element().tag;
    return tag.kind === "project" ? tag.component.path : null;
  };
  return (
    <TitledSection title="Element">
      <div class="grid gap-1 px-1">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <h4 class="min-w-0 break-all font-mono text-sm font-semibold">{tagText(element())}</h4>
          <Badge variant="outline">{element().tag.kind}</Badge>
        </div>
        <Show when={path()}>
          {(shown) => <p class="truncate font-mono text-xs text-muted-foreground">{shown()}</p>}
        </Show>
        <p
          class="text-xs text-muted-foreground"
          data-projection-render-scope={element().renderScope.scope}
        >
          {SCOPE_TEXT(element().renderScope)}
        </p>
        <Show when={!element().writable}>
          <p
            class="flex items-center gap-1.5 text-xs text-warning-foreground"
            data-projection-unwritable=""
          >
            <HelmIcon name="lock" class="size-3.5 shrink-0" />
            The project may not write this element's module; nothing here can be changed.
          </p>
        </Show>
        <Show when={structureDefinitionShownV1(session.mode(), element()) === "button"}>
          <div class="pt-1">
            <DefinitionModeButton
              label={session.label()}
              reading="Edit definition: reading its uses…"
              disabled={session.blocked() !== null}
              next={focusTarget(INSPECTOR, "[data-projection-definition-mode] button")}
              onClick={() => session.enterMode()}
            />
          </div>
        </Show>
      </div>
    </TitledSection>
  );
}

/**
 * The inspector under the Structure tree: one scroll of titled sections, 16 px apart. The modes it
 * is in show first as bars, then the last gesture's outcome and an edit's ask or problem (Q2), then
 * the element's sections. It stays under the tree in the detail pane, not a side column.
 */
export function StructureInspector(props: {
  readonly session: StructureInspectorSession;
}): JSX.Element {
  const session = props.session;
  let announce: HTMLParagraphElement | undefined;
  const say = (text: string): void => {
    if (announce) announce.textContent = text;
  };
  let pending: StructurePendingChildMoveV1 | null = null;
  const moves: ChildMoves = {
    sent: (move) => (pending = move),
    // Settled once the drawing has rendered: the gesture is read as it stands then. The row takes
    // the focus unless the person has gone on outside the inspector.
    drawn: (row, at, count) => {
      if (pending !== null)
        focusSoon(() => {
          const settle = structureChildSettleV1(pending, at, session.gesture());
          if (settle === "wait") return null;
          pending = null;
          if (settle === "drop") return null;
          say(`${at.key} moved to position ${at.index + 1} of ${count}.`);
          return focusIsIn(INSPECTOR) ? row : null;
        });
    },
    say,
  };
  // An edit's problem or ask, for the facts it was made on: another element's facts hide it.
  const [said, setSaid] = createSignal<{
    readonly at: ReturnType<StructureInspectorSession["facts"]>;
    readonly problem: string | null;
    readonly ask: SpreadAsk | null;
  } | null>(null);
  const report: PlanReport = (plan, agree) => {
    setSaid(
      plan === null
        ? null
        : {
            at: session.facts(),
            problem: structurePlanProblemTextV1(plan),
            ask: plan.kind === "ask" && agree !== undefined ? { names: plan.names, agree } : null,
          },
    );
    return plan;
  };
  const current = () => {
    const value = said();
    return value !== null && value.at === session.facts() ? value : null;
  };
  const definitionMode = () => {
    const facts = session.facts();
    return facts.phase === "ready" &&
      structureDefinitionShownV1(session.mode(), facts.reply.element) === "bar"
      ? session.mode()
      : undefined;
  };
  return (
    <section
      aria-label="Inspector"
      tabindex="-1"
      class="grid gap-4 border-t border-sidebar-border pt-3 focus-visible:outline-none"
      data-projection-inspector=""
    >
      <p
        ref={(element: HTMLParagraphElement) => (announce = element)}
        class="sr-only"
        role="status"
        data-projection-announce=""
      />
      <Show when={session.locked()}>
        <ModeBar
          inset
          role="status"
          label="Agent editing"
          icon="lock"
          title={STRUCTURE_INSPECTOR_BLOCK_TEXT.locked}
          marks={{ "data-projection-locked": "" }}
        />
      </Show>
      <Show when={definitionMode()}>
        {(mode) => (
          <ModeBar
            inset
            role="status"
            label="Definition mode"
            icon="pencil"
            title={structureDefinitionBannerTextV1(mode())}
            marks={{ "data-projection-definition-mode": "" }}
            back={DEFINITION_BUTTON}
          >
            <Button type="button" size="xs" variant="ghost" onClick={() => session.leaveMode()}>
              Done
            </Button>
          </ModeBar>
        )}
      </Show>
      <Show when={session.notice()}>
        {(text) => (
          <Callout role="status" data-projection-gesture-notice="">
            <div class="flex items-start gap-2">
              <p class="min-w-0 flex-1 break-words">{text()}</p>
              <IconButton
                label="Dismiss"
                size="icon-xs"
                variant="ghost"
                tooltipMarks={HELM_OVERLAY_MARKS}
                onClick={() => {
                  session.dismissNotice();
                  focusSoon(focusTarget(INSPECTOR));
                }}
              >
                <HelmIcon name="x" />
              </IconButton>
            </div>
          </Callout>
        )}
      </Show>
      <GestureStatus session={session} />
      <Show when={current()?.ask}>
        {(ask) => (
          <TopAlert
            variant="warning"
            role="alert"
            focus
            marks={{ "data-projection-spread-ask": "" }}
            title={<>The spread on this element may supply or override {ask().names.join(", ")}.</>}
            actions={
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={session.blocked() !== null}
                  onClick={() => ask().agree()}
                >
                  Save anyway
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setSaid(null)}>
                  Cancel
                </Button>
              </>
            }
          >
            <CalloutContent>Save anyway?</CalloutContent>
          </TopAlert>
        )}
      </Show>
      <Show when={current()?.problem}>
        {(text) => (
          <Callout variant="error" role="alert" data-projection-plan-problem="">
            <CalloutContent class="break-words">{text()}</CalloutContent>
          </Callout>
        )}
      </Show>
      <Show when={session.preview().problem}>
        {(shown) => (
          <Callout variant="warning" role="alert" data-projection-preview-problem={shown().kind}>
            <CalloutContent class="break-words">
              {structurePreviewProblemTextV1(shown())}
            </CalloutContent>
          </Callout>
        )}
      </Show>
      <Show when={session.facts()} keyed>
        {(facts) => {
          if (facts.phase === "none")
            return (
              <p class="text-xs text-muted-foreground" role="status">
                {
                  STRUCTURE_INSPECTOR_BLOCK_TEXT[
                    session.target() !== null && session.target()!.address === null
                      ? "following"
                      : "none"
                  ]
                }
              </p>
            );
          if (facts.phase === "loading")
            return <ListLoading label={STRUCTURE_INSPECTOR_BLOCK_TEXT.facts} rows={2} size="sm" />;
          if (facts.phase === "failed")
            return (
              <ListFailure
                title="The element could not be read"
                message={
                  facts.stale
                    ? "The application changed; following the selection to it."
                    : facts.message
                }
                onRetry={facts.stale ? undefined : () => session.retryFacts()}
              />
            );
          const element = facts.reply.element;
          const owners = [
            ...new Set(
              [element.mount, element.instance].filter((id): id is string => id !== undefined),
            ),
          ];
          return (
            <div class="grid gap-4" data-projection-facts="">
              <FactsHeader session={session} element={element} />
              <Show
                when={owners.length > 0}
                fallback={<ElementForm session={session} facts={element} report={report} />}
              >
                <TitledSection title="Instance">
                  <For each={owners}>
                    {(id) => (
                      <InstanceForm
                        session={session}
                        id={id}
                        facts={element}
                        report={report}
                        moves={moves}
                      />
                    )}
                  </For>
                </TitledSection>
              </Show>
            </div>
          );
        }}
      </Show>
      <StructureMoves session={session} />
      {/* Per selection serial, outside the facts: a re-read after a save or a stale basis keeps an open form. */}
      <Show when={session.target()?.serial} keyed>
        {(_serial: number) => <StructurePalette session={session} />}
      </Show>
    </section>
  );
}
