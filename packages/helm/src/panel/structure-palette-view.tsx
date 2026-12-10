// The inspector's palette: the catalog's items, where the selection lets an element go, the slot
// and parameter forms (re-read after each value, since candidates follow upstream values), and the
// submit that lowers the form to its one entry (`structure-palette.ts`) and sends it as one gesture
// through the inspector session. The form is kept through a refusal for a retry or Cancel, and
// closes once its insert saves (a read of the same values would name what it just made). The item
// is read again whenever the session's `readEpoch` moves (the facts came back under another basis,
// or a write was refused stale), so a submit carries a current basis; a read updates the controls
// in place, rows keyed by slot or parameter, so an open chooser or a focused field survives it. A
// placement that needs definition mode offers taking it here.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  Button,
  Callout,
  CalloutContent,
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@karst/catalog";
import type {
  SourceTargetTemplateFillValueV1,
  SourceTargetTemplateFillsV1,
  TemplateLiteralJsonV1,
} from "@karst/authoring-surface/source-target-contract";
import { createEffect, createSignal, For, Match, Show, Switch, untrack } from "solid-js";

import type {
  ApplicationElementFactsV1,
  ApplicationProjectionElementReplyV1,
  ApplicationTemplateCandidateV1,
  ApplicationTemplateSlotV1,
} from "../projection-protocol";
import { HelmIcon, type HelmIconName } from "./helm-icons";
import { focusSoon, focusTarget, returnFocus } from "./helm-focus";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { ListLoading } from "./list-status";
import { applicationDiagnosticsText } from "./application-channel";
import { ProblemLine, PropertyField, PropertyRow, PropertySelect } from "./property-row";
import { RowCard, RowCardFooter, CardRow, TitledSection } from "./settings-layout";
import { structureDefinitionModeCoversV1 } from "./structure-edit-plan";
import {
  structureCatalogReadV1,
  type StructureCatalogReadV1,
  type StructureInspectorSession,
} from "./structure-inspector-session";
import { DefinitionModeButton } from "./structure-move-view";
import {
  keepStructurePaletteChoicesV1,
  STRUCTURE_POSITION_TEXT_V1,
  structurePaletteChildV1,
  lowerStructurePaletteFormV1,
  refText,
  structurePaletteEnterV1,
  structurePaletteFillAtV1,
  structurePaletteGroupsV1,
  structurePaletteItemsV1,
  structurePaletteFreeParamV1,
  structurePaletteJsxChoicesV1,
  structurePaletteParamRequiredV1,
  structurePaletteParamRuleV1,
  structurePaletteProblemsByRowV1,
  structurePaletteSlotRuleV1,
  withStructurePaletteFillV1,
  type ApplicationCatalogBlueprintReadV1,
  type ApplicationCatalogRecipeReadV1,
  type ApplicationCatalogTemplateReadV1,
  type StructurePaletteFormV1,
  type StructurePaletteGroupV1,
  type StructurePaletteItemV1,
  type StructurePaletteJsxPositionV1,
  type StructurePaletteProblemV1,
  type StructurePaletteValueRuleV1,
} from "./structure-palette";

/** A candidate's value as a chosen fill or parameter spells it (`chosenOf`, the parameter text). */
const candidateValueText = (candidate: ApplicationTemplateCandidateV1): string =>
  typeof candidate.value === "object" ? refText(candidate.value) : String(candidate.value);
const candidateText = (candidate: ApplicationTemplateCandidateV1): string =>
  typeof candidate.value === "object" || candidate.type === undefined
    ? candidateValueText(candidate)
    : `${candidateValueText(candidate)}: ${candidate.type}`;
const itemText = (item: StructurePaletteItemV1): string =>
  item.kind === "template" || item.kind === "part"
    ? refText(item.template)
    : item.kind === "blueprint"
      ? item.blueprint
      : item.recipe;

const PROBLEM_TEXT: Readonly<Record<StructurePaletteProblemV1["reason"], string>> = {
  waiting: "fill its upstream first",
  required: "required",
  "not-a-candidate": "not one of the listed values",
  unfillable: "cannot be filled here",
  placement: "this item does not take that placement",
  "holder-other": "nothing can go beside this element",
  unwritable: "the module is not writable",
  "definition-mode": "the place renders more than once: take Edit definition first",
  selection: "select an element first",
  diagnostics: "the catalog refused a value",
  "stale-read": "read again",
};
const problemText = (problem: StructurePaletteProblemV1): string =>
  problem.waitingFor === undefined
    ? PROBLEM_TEXT[problem.reason]
    : `${PROBLEM_TEXT[problem.reason]} (${problem.waitingFor.join(", ")})`;

/** A candidate as the fill of a slot of `kind`. */
function candidateFill(
  kind: ApplicationTemplateSlotV1["kind"],
  value: ApplicationTemplateCandidateV1["value"],
): SourceTargetTemplateFillValueV1 | undefined {
  switch (kind) {
    case "literal":
      return typeof value === "object" ? undefined : { kind: "literal", value };
    case "field-path":
      return typeof value === "string" ? { kind: "field-path", path: [value] } : undefined;
    case "scope-binding":
      return typeof value === "string" ? { kind: "scope-binding", name: value } : undefined;
    case "child-template":
      return typeof value === "object"
        ? { kind: "child-template", ...structurePaletteChildV1(value) }
        : undefined;
    case "child-list":
      return typeof value === "object"
        ? { kind: "child-list", items: [structurePaletteChildV1(value)] }
        : undefined;
    default:
      return undefined;
  }
}

/** A free slot's typed text as its fill: a literal of the slot's literal kind, JSON for a structured literal, else expression source. */
function freeFill(
  slot: ApplicationTemplateSlotV1,
  text: string,
): SourceTargetTemplateFillValueV1 | undefined {
  if (text === "") return undefined;
  if (slot.kind === "expression") return { kind: "expression", source: text };
  const literal = slot.literal;
  if (literal === undefined) {
    try {
      return { kind: "literal", value: JSON.parse(text) as TemplateLiteralJsonV1 };
    } catch {
      return { kind: "literal", value: text };
    }
  }
  if (literal.kind === "number") {
    const number = Number(text);
    return Number.isNaN(number) ? undefined : { kind: "literal", value: number };
  }
  if (literal.kind === "boolean")
    return text === "true" || text === "false"
      ? { kind: "literal", value: text === "true" }
      : undefined;
  return { kind: "literal", value: text };
}

type ChoiceOption = { readonly key: string; readonly candidate: ApplicationTemplateCandidateV1 };

/**
 * One value control by its rule: waiting, unfillable, a choice among listed candidates, or free
 * text, drawn in a property row's value column. It stays mounted while its rule keeps its kind, so
 * a reply does not close an open chooser or blur a focused field; the chooser keeps its option
 * rows while a read lists the same values.
 */
function ValueControl(props: {
  readonly label: string;
  readonly rule: StructurePaletteValueRuleV1;
  readonly disabled: boolean;
  readonly chosen: string | undefined;
  readonly choose: (candidate: ApplicationTemplateCandidateV1 | undefined) => void;
  readonly type: (text: string) => void;
}): JSX.Element {
  const [text, setText] = createSignal(untrack(() => props.chosen) ?? "");
  let kept: readonly ChoiceOption[] = [];
  const options = (): readonly ChoiceOption[] => {
    const rule = props.rule;
    const next =
      rule.kind === "choose"
        ? rule.choices.map((candidate) => ({ key: candidateText(candidate), candidate }))
        : [];
    kept = keepStructurePaletteChoicesV1(kept, next, (option) => option.key);
    return kept;
  };
  return (
    <Switch>
      <Match when={props.rule.kind === "waiting" ? props.rule : null}>
        {(rule) => (
          <span class="min-w-0 truncate text-muted-foreground">
            waits for{" "}
            {(rule() as Extract<StructurePaletteValueRuleV1, { kind: "waiting" }>).waitingFor.join(
              ", ",
            )}
          </span>
        )}
      </Match>
      <Match when={props.rule.kind === "unfillable"}>
        <span class="text-muted-foreground">not fillable here</span>
      </Match>
      <Match when={props.rule.kind === "choose"}>
        <PropertySelect<ChoiceOption>
          label={props.label}
          options={options()}
          value={
            options().find((option) => candidateValueText(option.candidate) === props.chosen) ??
            null
          }
          disabled={props.disabled}
          onChange={(option) => props.choose(option?.candidate)}
        />
      </Match>
      <Match when={props.rule.kind === "free"}>
        <PropertyField
          label={props.label}
          value={text()}
          onChange={setText}
          disabled={props.disabled}
          placeholder="Add a value"
          onBlur={() => props.type(text())}
          onKeyDown={(event) => {
            if (event.key === "Enter") props.type(text());
          }}
        />
      </Match>
    </Switch>
  );
}

/**
 * Where an element goes at the selection, as one segmented control (a fieldset): the chosen
 * position pressed; a disabled one says why in a tooltip on a span, since a disabled button takes
 * no pointer.
 */
function Positions(props: {
  readonly facts: ApplicationElementFactsV1;
  readonly value: StructurePaletteJsxPositionV1 | undefined;
  readonly disabled: boolean;
  readonly label: string;
  readonly choose: (position: StructurePaletteJsxPositionV1) => void;
}): JSX.Element {
  return (
    <fieldset class="min-w-0">
      <legend class="sr-only">{props.label}</legend>
      <div class="inline-flex max-w-full flex-wrap gap-0.5 rounded-md border border-border p-0.5">
        <For each={structurePaletteJsxChoicesV1(props.facts)}>
          {(choice) => {
            const why = () =>
              choice.enabled
                ? choice.needsDefinitionMode
                  ? "Renders wherever the parent does: needs Edit definition"
                  : null
                : PROBLEM_TEXT[choice.reason];
            const button = (
              <Button
                type="button"
                size="xs"
                variant={props.value === choice.position ? "secondary" : "ghost"}
                aria-pressed={props.value === choice.position ? "true" : "false"}
                disabled={props.disabled || !choice.enabled}
                onClick={() => props.choose(choice.position)}
              >
                {STRUCTURE_POSITION_TEXT_V1[choice.position]}
              </Button>
            );
            return (
              <Show when={why()} fallback={button}>
                {(text) => (
                  <Tooltip placement="top">
                    <TooltipTrigger
                      as="span"
                      class="inline-flex"
                      tabindex={choice.enabled ? -1 : 0}
                    >
                      {button}
                    </TooltipTrigger>
                    <TooltipContent {...HELM_OVERLAY_MARKS}>{text()}</TooltipContent>
                  </Tooltip>
                )}
              </Show>
            );
          }}
        </For>
      </div>
    </fieldset>
  );
}

/** A row's problems under it, in the danger tone. */
const RowProblems = (props: {
  readonly problems: readonly StructurePaletteProblemV1[] | undefined;
}): JSX.Element => (
  <For each={props.problems ?? []}>
    {(problem) => <ProblemLine>{problemText(problem)}</ProblemLine>}
  </For>
);

type ItemRead = StructureCatalogReadV1<
  | ApplicationCatalogTemplateReadV1
  | ApplicationCatalogBlueprintReadV1
  | ApplicationCatalogRecipeReadV1
>;

/** The form of one chosen item: its read under the values so far, the values, the placement and the submit. */
function ItemForm(props: {
  readonly session: StructureInspectorSession;
  readonly item: Exclude<StructurePaletteItemV1, { kind: "part" }>;
  readonly close: () => void;
}): JSX.Element {
  const session = props.session;
  // Closed, or closed by its saved insert, with the focus in it: the focus goes to the palette's button.
  returnFocus(focusTarget("[data-projection-inspector]", "[data-projection-palette-trigger]"));
  /** The selected element's facts, re-read after a save or a stale basis; the form stays. */
  const facts = (): ApplicationProjectionElementReplyV1 | null => {
    const current = session.facts();
    return current.phase === "ready" ? current.reply : null;
  };
  const channel = session.channel;
  const [read, setRead] = createSignal<ItemRead>({ phase: "loading" });
  const [fills, setFills] = createSignal<SourceTargetTemplateFillsV1>({});
  const [params, setParams] = createSignal<Readonly<Record<string, TemplateLiteralJsonV1>>>({});
  // The values a read sends: a signal write is visible to reads only after the next flush, so a
  // read made right after a change would send the values before it.
  let fillsNow: SourceTargetTemplateFillsV1 = {};
  let paramsNow: Readonly<Record<string, TemplateLiteralJsonV1>> = {};
  const [position, setPosition] = createSignal<StructurePaletteJsxPositionV1 | undefined>(
    undefined,
  );
  const [positions, setPositions] = createSignal<
    Readonly<Record<string, StructurePaletteJsxPositionV1>>
  >({});
  const [path, setPath] = createSignal("");
  const [routePath, setRoutePath] = createSignal("");
  const [name, setName] = createSignal("");
  const [problems, setProblems] = createSignal<readonly StructurePaletteProblemV1[]>([]);
  let reads = 0;
  const reread = (): void => {
    const at = ++reads;
    const item = props.item;
    const query =
      item.kind === "template"
        ? { kind: "read" as const, template: item.template, fills: fillsNow }
        : item.kind === "blueprint"
          ? { kind: "read-blueprint" as const, blueprint: item.blueprint, params: paramsNow }
          : { kind: "read-recipe" as const, recipe: item.recipe, params: paramsNow };
    void channel.catalog(query).then((reply) => {
      if (at !== reads) return;
      setRead(
        structureCatalogReadV1(reply, (result) =>
          result.kind === "read" || result.kind === "blueprint" || result.kind === "recipe"
            ? result
            : undefined,
        ),
      );
    });
  };
  // The first read, and again under each newer basis.
  createEffect(
    () => session.readEpoch(),
    () => {
      reread();
    },
  );
  const disabled = () => session.blocked() !== null;
  const ready = () => {
    const current = read();
    return current.phase === "ready" ? current.value : null;
  };
  const failed = () => {
    const current = read();
    return current.phase === "failed" ? current.message : null;
  };
  const templateRead = () => {
    const value = ready();
    return value?.kind === "read" ? value : null;
  };
  const madeRead = () => {
    const value = ready();
    return value?.kind === "blueprint" || value?.kind === "recipe" ? value : null;
  };
  const blueprintRead = () => {
    const value = ready();
    return value?.kind === "blueprint" ? value : null;
  };
  const definitionMode = () => {
    const at = facts();
    return at !== null && structureDefinitionModeCoversV1(session.mode(), at.element.address);
  };
  /** Whether a chosen JSX position renders where it is not proven once, so the mode is needed first. */
  const needsMode = (): boolean => {
    const at = facts();
    if (at === null || definitionMode()) return false;
    const chosen =
      props.item.kind === "template" && props.item.placement === "jsx"
        ? [position()]
        : props.item.kind === "blueprint"
          ? Object.values(positions())
          : [];
    const choices = structurePaletteJsxChoicesV1(at.element);
    return chosen.some((wanted) =>
      choices.some(
        (choice) => choice.position === wanted && choice.enabled && choice.needsDefinitionMode,
      ),
    );
  };
  const setFill = (id: string, value: SourceTargetTemplateFillValueV1 | undefined): void => {
    try {
      fillsNow = withStructurePaletteFillV1(fillsNow, id, value);
    } catch {
      return;
    }
    setFills(fillsNow);
    reread();
  };
  const setParam = (param: string, value: TemplateLiteralJsonV1 | undefined): void => {
    const { [param]: _gone, ...rest } = paramsNow;
    paramsNow = value === undefined ? rest : { ...rest, [param]: value };
    setParams(paramsNow);
    reread();
  };
  const form = (): StructurePaletteFormV1 | null => {
    const current = read();
    const at = facts();
    if (current.phase !== "ready" || at === null) return null;
    const item = props.item;
    const value = current.value;
    if (item.kind === "template" && value.kind === "read") {
      const placement =
        item.placement === "jsx"
          ? {
              kind: "jsx" as const,
              at: { element: at.element, position: position() ?? "last" },
              definitionMode: definitionMode(),
            }
          : item.placement === "route"
            ? {
                kind: "route" as const,
                path: path(),
                ...(routePath() === "" ? {} : { routePath: routePath() }),
              }
            : { kind: "new-module" as const, path: path() };
      return {
        kind: "template",
        item,
        read: value,
        fills: fills(),
        placement,
        ...(name().trim() === "" ? {} : { name: name().trim() }),
      };
    }
    if (item.kind === "blueprint" && value.kind === "blueprint") {
      return {
        kind: "blueprint",
        read: value,
        params: params(),
        element: at.element,
        positions: positions(),
        definitionMode: definitionMode(),
      };
    }
    if (item.kind === "recipe" && value.kind === "recipe")
      return { kind: "recipe", read: value, params: params() };
    return null;
  };
  const submit = (): void => {
    const current = form();
    const at = read();
    const selected = facts();
    if (current === null || at.phase !== "ready" || selected === null) return;
    if (
      props.item.kind === "template" &&
      props.item.placement === "jsx" &&
      position() === undefined
    ) {
      setProblems([{ field: "placement", reason: "required" }]);
      return;
    }
    const lowered = lowerStructurePaletteFormV1(current);
    if (lowered.kind === "blocked") {
      setProblems(lowered.problems);
      return;
    }
    setProblems([]);
    // A JSX placement names the selected element: its facts' basis; otherwise the read's.
    const basis =
      (props.item.kind === "template" && props.item.placement !== "jsx") ||
      props.item.kind === "recipe"
        ? at.basis
        : selected.basis;
    session.submit({
      field: "palette",
      what: `Insert ${itemText(props.item)}`,
      input: { item: itemText(props.item) },
      basis,
      operations: lowered.operations,
    });
  };
  const chosenOf = (fill: SourceTargetTemplateFillValueV1 | undefined): string | undefined => {
    if (fill === undefined) return undefined;
    switch (fill.kind) {
      case "literal":
        return typeof fill.value === "object" ? JSON.stringify(fill.value) : String(fill.value);
      case "field-path":
        return fill.path.join(".");
      case "scope-binding":
        return fill.name;
      case "child-template":
        return refText(fill.template);
      case "child-list":
        return fill.items[0] === undefined ? undefined : refText(fill.items[0].template);
      case "expression":
        return fill.source;
      default:
        return undefined;
    }
  };
  const byRow = () => structurePaletteProblemsByRowV1(problems());
  const rowProblems = (field: string) => <RowProblems problems={byRow().rows.get(field)} />;
  const inserting = () => {
    const gesture = session.gesture();
    return gesture.phase === "pending" && gesture.gesture.field === "palette";
  };
  return (
    <RowCard data-projection-palette-form={itemText(props.item)}>
      <CardRow
        size="compact"
        title={<span class="font-mono">{itemText(props.item)}</span>}
        description={
          <Show when={ready()?.description}>
            {(text) => <span class="whitespace-pre-wrap">{text()}</span>}
          </Show>
        }
      >
        <IconButton
          label="Close"
          size="icon-xs"
          variant="ghost"
          tooltipMarks={HELM_OVERLAY_MARKS}
          onClick={() => props.close()}
        >
          <HelmIcon name="x" />
        </IconButton>
      </CardRow>
      <div class="grid px-2 pb-2">
        <Show when={read().phase === "loading"}>
          <ListLoading label={`Reading ${itemText(props.item)}`} rows={2} size="sm" />
        </Show>
        <Show when={failed()}>
          {(message) => <ProblemLine class="px-2">{message()}</ProblemLine>}
        </Show>
        {/* Not keyed: a read under new values updates the controls in place (rows keyed by id). */}
        <Show when={ready() !== null}>
          <Show when={(ready()?.diagnostics.length ?? 0) > 0}>
            <ProblemLine class="px-2">
              {applicationDiagnosticsText(ready()?.diagnostics ?? [])}
            </ProblemLine>
          </Show>
          <For each={templateRead()?.slots ?? []} keyed={(slot) => slot.id}>
            {(slot) => (
              <PropertyRow
                name={slot().id}
                mark={slot().required ? "required" : undefined}
                hint={slot().doc ?? slot().type ?? slot().id}
                disabled={disabled()}
                marks={{ "data-projection-palette-slot": slot().id }}
                below={rowProblems(`fills.${slot().id}`)}
              >
                <ValueControl
                  label={`Slot ${slot().id}`}
                  rule={structurePaletteSlotRuleV1(slot())}
                  disabled={disabled()}
                  chosen={chosenOf(structurePaletteFillAtV1(fills(), slot().id))}
                  choose={(candidate) =>
                    setFill(
                      slot().id,
                      candidate === undefined
                        ? undefined
                        : candidateFill(slot().kind, candidate.value),
                    )
                  }
                  type={(text) => setFill(slot().id, freeFill(slot(), text))}
                />
              </PropertyRow>
            )}
          </For>
          <For each={madeRead()?.params ?? []} keyed={(param) => param.name}>
            {(param) => (
              <PropertyRow
                name={param().name}
                mark={structurePaletteParamRequiredV1(param()) ? "required" : undefined}
                hint={param().doc ?? param().kind}
                disabled={disabled()}
                marks={{ "data-projection-palette-param": param().name }}
                below={rowProblems(`params.${param().name}`)}
              >
                <ValueControl
                  label={`Parameter ${param().name}`}
                  rule={structurePaletteParamRuleV1(
                    param(),
                    madeRead()?.kind === "blueprint" ? "blueprint" : "recipe",
                  )}
                  disabled={disabled()}
                  chosen={
                    !Object.hasOwn(params(), param().name)
                      ? undefined
                      : typeof params()[param().name] === "string"
                        ? (params()[param().name] as string)
                        : JSON.stringify(params()[param().name])
                  }
                  choose={(candidate) =>
                    setParam(
                      param().name,
                      candidate === undefined || typeof candidate.value === "object"
                        ? undefined
                        : candidate.value,
                    )
                  }
                  type={(text) =>
                    setParam(param().name, structurePaletteFreeParamV1(param(), text))
                  }
                />
              </PropertyRow>
            )}
          </For>
          <Show when={props.item.kind === "template" ? props.item : null}>
            {(item) => (
              <>
                <Show when={item().placement === "jsx" ? facts() : null}>
                  {(at) => (
                    <PropertyRow
                      name="where"
                      mark="required"
                      hint="Where to insert"
                      below={rowProblems("placement")}
                    >
                      <Positions
                        facts={at().element}
                        value={position()}
                        disabled={disabled()}
                        label="Where to insert"
                        choose={setPosition}
                      />
                    </PropertyRow>
                  )}
                </Show>
                <Show when={item().placement !== "jsx"}>
                  <PropertyRow
                    name="module"
                    mark="required"
                    hint={item().placement === "route" ? "Page module path" : "Module path"}
                    disabled={disabled()}
                    below={rowProblems("placement")}
                  >
                    <PropertyField
                      label={item().placement === "route" ? "Page module path" : "Module path"}
                      value={path()}
                      placeholder="src/…"
                      disabled={disabled()}
                      mono
                      onChange={setPath}
                    />
                  </PropertyRow>
                  <Show when={item().placement === "route" && item().layout !== true}>
                    <PropertyRow name="route" hint="Route path" disabled={disabled()}>
                      <PropertyField
                        label="Route path"
                        value={routePath()}
                        placeholder="/path"
                        disabled={disabled()}
                        mono
                        onChange={setRoutePath}
                      />
                    </PropertyRow>
                  </Show>
                </Show>
                <PropertyRow name="name" mark="optional" hint="Instance name" disabled={disabled()}>
                  <PropertyField
                    label="Instance name (optional)"
                    value={name()}
                    placeholder="optional"
                    disabled={disabled()}
                    mono
                    onChange={setName}
                  />
                </PropertyRow>
              </>
            )}
          </Show>
          <For
            each={blueprintRead()?.parts.filter((part) => part.placement === "component") ?? []}
            keyed={(part) => part.part}
          >
            {(part) => (
              <Show when={facts()}>
                {(at) => (
                  <PropertyRow
                    name={part().part}
                    mark="required"
                    hint={`Part ${part().part} (${part().template})`}
                    below={rowProblems(`placements.${part().part}`)}
                  >
                    <Positions
                      facts={at().element}
                      value={positions()[part().part]}
                      disabled={disabled()}
                      label={`Where to place ${part().part}`}
                      choose={(choice) =>
                        setPositions((current) => ({ ...current, [part().part]: choice }))
                      }
                    />
                  </PropertyRow>
                )}
              </Show>
            )}
          </For>
        </Show>
      </div>
      <Show when={byRow().form.length > 0}>
        <div class="px-4 pb-3">
          <Callout variant="error" role="alert">
            <For each={byRow().form}>
              {(problem) => (
                <CalloutContent class="break-words">
                  <span class="font-mono">{problem.field}</span>: {problemText(problem)}
                </CalloutContent>
              )}
            </For>
          </Callout>
        </div>
      </Show>
      <RowCardFooter
        note={
          <Show when={needsMode()}>
            <DefinitionModeButton
              label={session.label()}
              reading="Edit definition: reading its uses…"
              disabled={disabled()}
              next={focusTarget(
                "[data-projection-inspector]",
                "[data-projection-definition-mode] button",
              )}
              onClick={() => session.enterMode()}
            />
          </Show>
        }
      >
        <Button
          type="button"
          size="sm"
          loading={inserting()}
          disabled={disabled() || read().phase !== "ready" || facts() === null}
          onClick={submit}
        >
          Insert
        </Button>
      </RowCardFooter>
    </RowCard>
  );
}

const GROUP_TEXT: Readonly<
  Record<StructurePaletteGroupV1, { readonly label: string; readonly icon: HelmIconName }>
> = {
  elements: { label: "Elements", icon: "box" },
  pages: { label: "Pages", icon: "file-text" },
  modules: { label: "Modules", icon: "code" },
  assemblies: { label: "Assemblies", icon: "layers" },
  recipes: { label: "Recipes", icon: "book-open" },
  parts: { label: "Parts", icon: "puzzle" },
};

/** The picker's search field. */
const SEARCH = "[data-projection-palette-search]";

/** A picker row's cmdk value, unique in the catalog: its kind and its full reference or name. */
const itemKey = (item: StructurePaletteItemV1): string =>
  item.kind === "blueprint"
    ? `blueprint:${item.blueprint}`
    : item.kind === "recipe"
      ? `recipe:${item.recipe}`
      : `${item.kind}:${refText(item.template)}`;

/**
 * The palette: its button opens a popover holding the catalog's `Command`, a search field over the
 * catalog's items in groups, each row a tile with the group's icon, the name and its chips. The
 * arrows move the highlight and Enter takes it; Enter before any arrow takes the first match once
 * something is typed, and a part is listed but not chosen (Q7, `structurePaletteEnterV1`). The
 * chosen item's form opens under the button. Mount it per selection serial: the open form survives
 * the selection following a save.
 */
export function StructurePalette(props: {
  readonly session: StructureInspectorSession;
}): JSX.Element {
  const session = props.session;
  const [open, setOpen] = createSignal(false);
  const [search, setSearch] = createSignal("");
  // Whether an arrow moved the highlight since the search last changed: Enter then takes it.
  let navigated = false;
  const [list, setList] = createSignal<StructureCatalogReadV1<readonly StructurePaletteItemV1[]>>({
    phase: "loading",
  });
  /** The chosen item, with the count of saved inserts when it was chosen. */
  const [chosen, setChosen] = createSignal<{
    readonly item: Exclude<StructurePaletteItemV1, { kind: "part" }>;
    readonly saves: number;
  } | null>(null);
  /** The open form's item: a saved insert closes it, so its values are never read again as new. */
  const shown = (): Exclude<StructurePaletteItemV1, { kind: "part" }> | null => {
    const current = chosen();
    return current !== null && current.saves === session.paletteSaves() ? current.item : null;
  };
  // A part is listed but not chosen: it goes into its family's slots.
  const choose = (item: StructurePaletteItemV1): void => {
    if (item.kind === "part") return;
    setChosen({ item, saves: session.paletteSaves() });
    setOpen(false);
  };
  const groups = () => {
    const current = list();
    return current.phase === "ready" ? structurePaletteGroupsV1(current.value, search()) : [];
  };
  const change = (next: boolean): void => {
    setOpen(next);
    if (!next) return;
    setSearch("");
    setList({ phase: "loading" });
    void session.channel
      .catalog({ kind: "list" })
      .then((reply) =>
        setList(
          structureCatalogReadV1(reply, (result) =>
            result.kind === "listed" ? structurePaletteItemsV1(result) : undefined,
          ),
        ),
      );
  };
  return (
    <TitledSection title="Insert" data-projection-palette="">
      <Popover placement="bottom-start" open={open()} onOpenChange={change}>
        <PopoverTrigger
          as={Button}
          type="button"
          size="sm"
          variant="outline"
          class="w-fit"
          data-projection-palette-trigger=""
        >
          <HelmIcon name="plus" />
          From the catalog…
        </PopoverTrigger>
        <PopoverContent
          {...HELM_OVERLAY_MARKS}
          aria-label="Insert from the catalog"
          class="w-80 p-0 text-xs"
          // The search takes the focus, so typing searches at once; so does the popover itself.
          onOpenAutoFocus={(event: Event) => {
            event.preventDefault();
            focusSoon(() => document.querySelector<HTMLElement>(SEARCH));
          }}
          onFocusIn={(event: FocusEvent) => {
            if (event.target === event.currentTarget)
              document.querySelector<HTMLElement>(SEARCH)?.focus();
          }}
        >
          <Command
            shouldFilter={false}
            class="rounded-none bg-transparent"
            onKeyDown={(event: KeyboardEvent) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") navigated = true;
              if (event.key !== "Enter" || navigated) return;
              event.preventDefault();
              const item = structurePaletteEnterV1(groups(), search());
              if (item !== null) choose(item);
            }}
          >
            <CommandInput
              value={search()}
              onValueChange={(text: string) => {
                navigated = false;
                setSearch(text);
              }}
              aria-label="Search the catalog"
              data-projection-palette-search=""
              placeholder="Search the catalog…"
              class="text-sm"
            />
            <CommandList class="max-h-80 p-1">
              <Show when={list()} keyed>
                {(current) => {
                  if (current.phase === "loading")
                    return <ListLoading label="Reading the catalog" rows={3} size="sm" />;
                  if (current.phase === "failed")
                    return <ProblemLine class="px-2 py-3">{current.message}</ProblemLine>;
                  return (
                    <Show
                      when={groups().length > 0}
                      fallback={
                        <p class="px-2 py-3 text-muted-foreground" role="status">
                          No matches for “{search().trim()}”.
                        </p>
                      }
                    >
                      <For each={groups()}>
                        {(group) => (
                          <CommandGroup heading={GROUP_TEXT[group.group].label}>
                            <For each={group.rows}>
                              {(row) => (
                                <CommandItem
                                  value={itemKey(row.item)}
                                  disabled={row.item.kind === "part"}
                                  class="h-auto py-1 text-xs"
                                  data-projection-palette-item={row.item.kind}
                                  title={row.item.description ?? undefined}
                                  onSelect={() => choose(row.item)}
                                >
                                  <span class="grid size-7 shrink-0 place-items-center rounded-sm border border-border bg-card text-muted-foreground">
                                    <HelmIcon name={GROUP_TEXT[group.group].icon} class="size-4" />
                                  </span>
                                  <span class="grid min-w-0 gap-0.5">
                                    <span class="truncate font-medium">{row.name}</span>
                                    <Show when={row.chips.length > 0}>
                                      <span class="flex min-w-0 flex-wrap gap-1">
                                        <For each={row.chips}>
                                          {(chip) => (
                                            <span class="max-w-full truncate rounded-sm bg-muted px-1 font-mono text-muted-foreground">
                                              {chip}
                                            </span>
                                          )}
                                        </For>
                                      </span>
                                    </Show>
                                  </span>
                                </CommandItem>
                              )}
                            </For>
                          </CommandGroup>
                        )}
                      </For>
                    </Show>
                  );
                }}
              </Show>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <Show when={shown()} keyed>
        {(item) => <ItemForm session={session} item={item} close={() => setChosen(null)} />}
      </Show>
    </TitledSection>
  );
}
