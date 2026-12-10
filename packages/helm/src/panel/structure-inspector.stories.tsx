// The Structure inspector on a fixture session: each state the inspector, its moves and its palette
// show, without a page or a projection service. The session is a plain object over signals; a
// story's `play` drives what needs a click (the palette, Move to).
import type { AuthoredSiteAddress } from "@karst/atlas";
import type {
  SourceTargetBasisV1,
  SourceTargetCatalogAssemblyV1,
  SourceTargetCatalogInstanceReadV1,
} from "@karst/authoring-surface/source-target-contract";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type {
  ApplicationCatalogResultV1,
  ApplicationElementFactsV1,
  ApplicationTemplateSlotV1,
} from "../projection-protocol";
import type { ProjectionChannel } from "./projection-channel";
import type { ProjectionStructureRowV1 } from "./projection-structure";
import type { ProjectionStructureActions } from "./projection-structure-actions";
import { StructureDragChip, StructureView } from "./projection-structure-view";
import type {
  StructureDefinitionModeV1,
  StructureMoveDefinitionModeV1,
} from "./structure-edit-plan";
import type { StructureGestureStateV1 } from "./structure-gesture";
import type { StructureFactsV1, StructureInspectorSession } from "./structure-inspector-session";
import { StructureInspector } from "./structure-inspector-view";
import type { StructureListAppendV1 } from "./structure-instance-slots";
import { STRUCTURE_PREVIEW_CLOSED_V1 } from "./structure-local-preview";
import type { StructureMoveIntentV1, StructureMovePlanV1 } from "./structure-move-plan";

const meta = { title: "Helm/Projection/Inspector" } satisfies Meta;

export default meta;

/** Fixture data the contract types too precisely to spell out here. */
const cast = <T,>(value: unknown): T => value as T;

const BASIS = cast<SourceTargetBasisV1>({ kind: "project", snapshot: { revision: 3 } });
const address = (siteId: string): AuthoredSiteAddress =>
  cast<AuthoredSiteAddress>({
    rosterId: `b3:${"e".repeat(32)}`,
    ref: {
      container: {
        kind: "declaration",
        declaration: {
          scope: "module",
          modulePath: "src/billing/invoice.tsx",
          localName: "Invoice",
        },
      },
      siteId,
    },
  });

const BUTTON: ApplicationElementFactsV1 = {
  address: address("s7"),
  tag: { kind: "intrinsic", tag: "button" },
  attributes: [
    { name: "type", spreadAfter: false, value: "string", text: "submit" },
    { name: "tabIndex", spreadAfter: false, value: "number", number: 0 },
    { name: "disabled", spreadAfter: false, value: "boolean", boolean: false },
    { name: "onClick", spreadAfter: false, value: "expression" },
    { name: "class", spreadAfter: true, value: "string", text: "primary" },
  ],
  spread: true,
  content: { kind: "text", text: "Pay invoice" },
  holder: { kind: "element", parent: address("s1") },
  writable: true,
  executor: "esm",
  renderScope: { scope: "once" },
  slots: [],
};

const CARD: ApplicationElementFactsV1 = {
  ...BUTTON,
  address: address("s5"),
  tag: {
    kind: "project",
    tag: "Card",
    component: { path: "src/lib/card.tsx", name: "Card" },
  },
  attributes: [],
  spread: false,
  content: { kind: "other" },
  instance: "card-1",
  renderScope: { scope: "once" },
};

const ready = (element: ApplicationElementFactsV1): StructureFactsV1 => ({
  phase: "ready",
  reply: { revision: 1, outcome: "element", basis: BASIS, element },
});

const gesture = (what: string) =>
  cast<Extract<StructureGestureStateV1, { phase: "pending" }>["gesture"]>({
    request: { requestId: "r-1" },
    field: "attribute:type",
    input: "button",
    owner: 1,
    what,
  });

const INSTANCE = cast<SourceTargetCatalogInstanceReadV1>({
  record: {
    id: "card-1",
    item: "card@1",
    version: "1",
    seal: "s",
    fills: {
      title: { kind: "literal", value: "Invoice" },
      tone: { kind: "literal", value: "plain" },
      items: {
        kind: "child-list",
        items: [
          { key: "a1", item: "library:row@1", fills: {} },
          { key: "b2", item: "library:row@1", fills: {} },
          { key: "c3", item: "library:badge@1", fills: {} },
        ],
      },
    },
    assembly: { id: "billing-1", part: "summary" },
  },
  root: { path: "src/billing/invoice.tsx", name: "Invoice" },
  members: [],
  status: { integrity: "clean", item: "resolved", upgrade: "none" },
  assembly: { id: "billing-1", part: "summary" },
});

const slot = (id: string, extra: Partial<ApplicationTemplateSlotV1>): ApplicationTemplateSlotV1 =>
  cast({
    id,
    kind: "literal",
    required: true,
    type: "string",
    ...extra,
  });

const CARD_SLOTS: readonly ApplicationTemplateSlotV1[] = [
  slot("title", { literal: { kind: "string" } }),
  slot("tone", {
    required: false,
    literal: { kind: "union", values: ["plain", "accent", "danger"] },
  }),
  slot("items", { kind: "child-list", templates: ["row@1", "badge@1"] }),
];

const ASSEMBLY = cast<SourceTargetCatalogAssemblyV1>({
  id: "billing-1",
  path: "src/billing/assembly.ts",
  blueprint: { name: "billing", version: "1" },
  params: { currency: "EUR", pageSize: 20, archived: false },
  integrity: "clean",
  upgrade: "none",
  parts: {},
  borrowed: {},
});

const APPEND: StructureListAppendV1 = {
  offered: true,
  choices: cast([
    { template: { library: "row@1" }, intent: { kind: "slot.append" } },
    { template: { library: "badge@1" }, intent: { kind: "slot.append" } },
  ]),
  needs: [{ template: { library: "chart@1" }, slots: ["series"] }],
};

const LISTED: ApplicationCatalogResultV1 = {
  kind: "listed",
  templates: [
    {
      template: { library: "button@1" },
      description: "A button that runs an action.",
      requiredSlots: [],
      placements: ["jsx"],
    },
    {
      template: { project: { path: "src/lib/card.tsx", export: "Card" } },
      description: "The project's card.",
      requiredSlots: [],
      placements: ["jsx"],
    },
    {
      template: { library: "list-page@1" },
      description: "A page listing a collection.",
      page: { kind: "collection" },
      requiredSlots: [],
      placements: ["route"],
    },
    {
      template: { library: "row@1" },
      description: null,
      requiredSlots: [],
      placements: ["jsx"],
      partOf: [{ template: "card@1", slot: "items" }],
    },
  ],
  blueprints: [
    {
      blueprint: "billing",
      description: "Invoices, payments and their pages.",
      params: [],
      parts: [],
      targets: ["project"],
    } as never,
  ],
  recipes: [{ recipe: "crud", description: "Create, read, update and delete pages." } as never],
  diagnostics: [],
};

const BUTTON_READ: ApplicationCatalogResultV1 = {
  kind: "read",
  template: { library: "button@1" },
  description: "A button that runs an action.",
  slots: [
    slot("label", { literal: { kind: "string" }, doc: "The button's text" }),
    slot("variant", {
      required: false,
      literal: { kind: "union", values: ["default", "secondary", "ghost"] },
      candidates: [{ value: "default" }, { value: "secondary" }, { value: "ghost" }],
    } as Partial<ApplicationTemplateSlotV1>),
    slot("onPress", { kind: "expression", type: "() => void" }),
  ],
  diagnostics: [],
};

/** The catalog: the list, and Button's read; every other read is refused. */
const catalog: ProjectionChannel["catalog"] = (query) =>
  Promise.resolve(
    query.kind === "list" || (query.kind === "read" && "library" in query.template)
      ? {
          kind: "served",
          value: cast({ basis: BASIS, result: query.kind === "list" ? LISTED : BUTTON_READ }),
        }
      : {
          kind: "refused",
          diagnostics: [
            { code: "KST_HISTORY_REQUEST_INVALID", fault: "user", message: "Not in this story." },
          ],
        },
  );

const NOT_SERVED = () => Promise.resolve({ kind: "unavailable" } as const);

interface Fixture {
  readonly facts?: StructureFactsV1;
  readonly gesture?: StructureGestureStateV1;
  readonly locked?: boolean;
  readonly notice?: string;
  readonly mode?: StructureDefinitionModeV1;
  readonly moveMode?: StructureMoveDefinitionModeV1;
  readonly moveTo?: ReturnType<StructureInspectorSession["moveTo"]>;
  readonly plan?: (intent: StructureMoveIntentV1) => StructureMovePlanV1 | null;
  readonly problem?: boolean;
  /** What a committed element edit plans: an ask or why nothing was sent; an agreed ask writes. */
  readonly edit?: ReturnType<StructureInspectorSession["editElement"]>;
  readonly instance?: SourceTargetCatalogInstanceReadV1;
}

const DEFINITION_MODE = cast<StructureDefinitionModeV1>({
  definition: { path: "src/billing/invoice.tsx", name: "Invoice" },
  label: "Edit definition: Invoice, 2 uses",
});
const WRITE = cast<ReturnType<StructureInspectorSession["editElement"]>>({ kind: "write" });

/**
 * A session over fixture state that answers its controls as the session would, without a service:
 * modes, Move to, the notice and an alert's answers change it; a reorder saves at once, read back
 * in the new order; an insert saves. Drafts are kept, so fields can be typed in.
 */
function fixture(input: Fixture = {}): StructureInspectorSession {
  const [drafts, setDrafts] = createSignal<Readonly<Record<string, unknown>>>({});
  const [mode, setMode] = createSignal(input.mode);
  const [moveMode, setMoveMode] = createSignal(input.moveMode);
  const [moveTo, setMoveTo] = createSignal(input.moveTo ?? null);
  const [notice, setNotice] = createSignal(input.notice ?? null);
  const [gestureState, setGesture] = createSignal<StructureGestureStateV1>(
    input.gesture ?? { phase: "idle" },
  );
  const [instance, setInstance] = createSignal(input.instance ?? INSTANCE);
  const [saves, setSaves] = createSignal(0);
  const facts = input.facts ?? ready(BUTTON);
  const blocked = () => {
    const phase = gestureState().phase;
    return input.locked
      ? "locked"
      : phase === "pending"
        ? "pending"
        : phase === "confirm"
          ? "confirming"
          : null;
  };
  const idle = () => setGesture({ phase: "idle" });
  const nothing = () => null;
  const done = () => {};
  return {
    channel: {
      graph: NOT_SERVED,
      read: NOT_SERVED,
      element: NOT_SERVED,
      catalog,
      check: NOT_SERVED,
      write: NOT_SERVED,
      rebase: NOT_SERVED,
    },
    target: () => ({ serial: 1, address: BUTTON.address, graph: "g" }),
    facts: () => facts,
    gesture: gestureState,
    savedWrite: nothing,
    notice,
    locked: () => input.locked === true,
    blocked,
    mode,
    label: () => ({
      phase: "ready",
      label: cast({ text: "Edit definition: Invoice, 2 uses" }),
    }),
    readEpoch: () => 0,
    paletteSaves: saves,
    movePlan: (intent) => input.plan?.(intent) ?? null,
    move: nothing,
    moveLabel: () => ({
      phase: "ready",
      label: cast({ text: "Edit definitions: Invoice, 2 uses -> App, once" }),
    }),
    moveMode,
    enterMoveMode: () =>
      setMoveMode(
        cast({
          label: "Edit definitions: Invoice, 2 uses -> App, once",
          taken: "Invoice, 2 uses -> App, once",
        }),
      ),
    leaveMoveMode: () => setMoveMode(undefined),
    moveTo,
    startMoveTo: () => setMoveTo({ phase: "choosing" }),
    chooseDestination: () => false,
    cancelMoveTo: () => {
      if (moveTo() === null) return false;
      setMoveTo(null);
      return true;
    },
    setTree: done,
    watchMoves: () => done,
    dragContext: () => cast({ blocked: blocked(), owner: 1, basis: BASIS, graph: "g" }),
    hoverMove: done,
    dropMove: () => "blocked",
    instance: () => ({ phase: "ready", value: instance(), basis: BASIS }),
    template: () => ({
      phase: "ready",
      value: cast({ kind: "read", slots: CARD_SLOTS }),
      basis: BASIS,
    }),
    listAppend: () => APPEND,
    assembly: () => ({ phase: "ready", value: ASSEMBLY, basis: BASIS }),
    draft: (field) => drafts()[field] as never,
    setDraft: (field, value) => setDrafts((all) => ({ ...all, [field]: value })),
    enterMode: () => setMode(DEFINITION_MODE),
    leaveMode: () => setMode(undefined),
    editElement: (edit) => (edit.spreadConfirmed ? WRITE : (input.edit ?? null)),
    preview: () =>
      input.problem
        ? {
            ...STRUCTURE_PREVIEW_CLOSED_V1,
            problem: cast({ kind: "failed", message: "the value does not parse" }),
          }
        : STRUCTURE_PREVIEW_CLOSED_V1,
    previewInput: done,
    previewEnd: done,
    previewNodes: () => [],
    setServed: done,
    setObserved: done,
    editInstance: (edit) => {
      const intent = edit.intents[0];
      if (intent?.kind !== "slot.reorder") return null;
      const now = instance();
      const list = now.record.fills[intent.slot] as { items: { key: string }[] };
      const items = [...list.items];
      const at = items.findIndex((item) => item.key === intent.key);
      const to = intent.direction === "up" ? at - 1 : at + 1;
      [items[at], items[to]] = [items[to]!, items[at]!];
      setInstance(
        cast({
          ...now,
          record: {
            ...now.record,
            fills: { ...now.record.fills, [intent.slot]: { ...list, items } },
          },
        }),
      );
      setGesture({
        phase: "done",
        gesture: { ...gesture(edit.what), field: edit.field },
        outcome: "saved",
      });
      return WRITE;
    },
    editAssembly: nothing,
    submit: () => {
      setSaves((count) => count + 1);
      return true;
    },
    confirmReasons: idle,
    confirmOperation: nothing,
    retryNow: done,
    discard: idle,
    cancel: idle,
    dismissNotice: () => setNotice(null),
    retryFacts: done,
    setTarget: done,
    setLocked: done,
    prepareReload: () => true,
    dispose: done,
  };
}

const MOVE: StructureMovePlanV1 = cast({ kind: "move", notice: "keeps-state" });
const plans = (intent: StructureMoveIntentV1): StructureMovePlanV1 =>
  intent.kind === "up" || intent.kind === "to"
    ? MOVE
    : intent.kind === "down"
      ? cast({ kind: "not-offered", reason: "last" })
      : intent.kind === "into"
        ? cast({ kind: "needs-mode", ends: { placement: "inside" } })
        : cast({ kind: "move", notice: "starts-fresh" });

/** The tree as far as Move to needs it: one root and one row, none drawn; it takes the keys. */
const TREE = cast<ProjectionStructureActions>({
  roots: () => ({ source: "page", nodes: ["decl:billing/invoice#Invoice"] }),
  structure: () => ({ rows: new Map([["s1", {}]]), trees: [] }),
  visible: () => [],
  selecting: () => false,
  selection: () => ({
    selection: null,
    reveal: null,
    stopped: null,
    rebase: null,
    cleared: null,
    moved: null,
  }),
  key: () => false,
});

function Pane(props: { readonly session: StructureInspectorSession; readonly tree?: boolean }) {
  return (
    <div
      class="min-h-0 space-y-3 overflow-y-auto bg-sidebar p-3 text-sidebar-foreground font-sans"
      style={{ width: "520px" }}
    >
      {props.tree && <StructureView store={cast({})} actions={TREE} moves={props.session} />}
      <StructureInspector session={props.session} />
    </div>
  );
}

const story = (
  input: Fixture = {},
  play?: () => Promise<void>,
  tree?: boolean,
): StoryObj<typeof meta> => ({
  render: () => {
    // One session for the tree and the inspector: a prop is read again on each use.
    const session = fixture(input);
    return <Pane session={session} tree={tree} />;
  },
  ...(play === undefined ? {} : { play }),
});

/** Waits up to 5 s for `find` to return an element. */
const waitFor = async <T,>(find: () => T | null | undefined, what: string): Promise<T> => {
  const deadline = Date.now() + 5000;
  for (;;) {
    const found = find();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
/** Waits for `find` to return an element, then clicks it. */
const clickWhen = async (find: () => HTMLElement | null | undefined, what: string) =>
  (await waitFor(find, what)).click();
/** Waits until the focused element is the one `find` returns. */
const focused = <T extends Element>(find: () => T | null | undefined, what: string) =>
  waitFor<T>(() => {
    const target = find();
    return target != null && document.activeElement === target ? target : null;
  }, `the focus on ${what}`);
const button =
  (text: string, within = "") =>
  () =>
    [...document.querySelectorAll<HTMLElement>(`${within} button`)].find((item) =>
      item.textContent?.trim().startsWith(text),
    );
const one =
  <T extends HTMLElement = HTMLElement>(selector: string) =>
  () =>
    document.querySelector<T>(selector);
const INSPECTOR = one("[data-projection-inspector]");
/** Types `text` into `field` as a person would, then, once it has rendered, presses `key` there. */
const type = async (field: HTMLInputElement, text: string, key?: string) => {
  field.focus();
  field.value = text;
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (key !== undefined)
    field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
};
const press = (target: HTMLElement, key: string, altKey = false) =>
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, altKey, bubbles: true, cancelable: true }),
  );

/** A `<button>`: text, number, boolean and expression attributes, a spread, its text content. */
export const Facts = story();
export const Reading = story({ facts: { phase: "loading" } });
export const FactsFailed = story({
  facts: { phase: "failed", message: "The element read timed out.", stale: false },
});
export const Locked = story({ locked: true });
const REPEATED: ApplicationElementFactsV1 = {
  ...BUTTON,
  renderScope: { scope: "repeated", reason: "uses" },
};
/** Repeated: edits wait for the definition mode; taking it hands the focus to its Done and back. */
export const NeedsDefinition = story({ facts: ready(REPEATED) }, async () => {
  await clickWhen(one("[data-projection-definition-button]"), "Edit definition");
  (await focused(one("[data-projection-definition-mode] button"), "the mode's Done")).click();
  await focused(one("[data-projection-definition-button]"), "Edit definition");
});
export const DefinitionMode = story({ facts: ready(REPEATED), mode: DEFINITION_MODE });
/** Dismiss hands the focus to the inspector. */
export const Notice = story({ notice: "type of <button>: saved after you left it." }, async () => {
  await clickWhen(one('[data-projection-gesture-notice] button[aria-label="Dismiss"]'), "Dismiss");
  await focused(INSPECTOR, "the inspector");
});
export const Pending = story({
  gesture: { phase: "pending", gesture: gesture("type of <button>") },
});
/** Ask now takes the focus; Stop asking ends the alert and the focus goes to the inspector. */
export const Unknown = story(
  {
    gesture: {
      phase: "unknown",
      gesture: gesture("type of <button>"),
      message: "The service did not answer.",
      sending: false,
    },
  },
  async () => {
    await focused(button("Ask now"), "Ask now");
    await clickWhen(button("Stop asking"), "Stop asking");
    await focused(INSPECTOR, "the inspector");
  },
);
export const Refused = story({
  gesture: {
    phase: "refused",
    gesture: gesture("type of <button>"),
    message: "The module changed under the edit.",
    diagnostics: [],
    stale: true,
    locked: false,
  },
});
/** The confirmation takes the focus to its first answer; Cancel ends it. */
export const Confirm = story(
  {
    gesture: {
      phase: "confirm",
      gesture: gesture("Text of <button>"),
      confirmation: cast({ operationId: "op-1", reasons: ["renames"], misfits: [] }),
      confirming: false,
      message: null,
    },
  },
  async () => {
    await focused(button("Confirm and save"), "Confirm and save");
    await clickWhen(button("Cancel", "[data-projection-gesture]"), "Cancel");
    await focused(INSPECTOR, "the inspector");
  },
);
export const PreviewProblem = story({ problem: true });
const TYPE_FIELD = () =>
  document.querySelector<HTMLInputElement>('[data-projection-field="attribute:type"]');
/**
 * A changed attribute on an element with a spread asks first, at the inspector's top, with the
 * focus on Save anyway; saving hands the focus back to the field.
 */
export const SpreadAsk = story({ edit: cast({ kind: "ask", names: ["type"] }) }, async () => {
  await type(await waitFor(TYPE_FIELD, "the type field"), "reset", "Enter");
  (await focused(button("Save anyway"), "Save anyway")).click();
  await focused(TYPE_FIELD, "the type field");
});
/**
 * The plan sends nothing and says why at the inspector's top; a new attribute whose edit sends
 * nothing stays open.
 */
export const PlanProblem = story(
  { edit: cast({ kind: "disabled", reason: "empty" }) },
  async () => {
    await clickWhen(one('button[aria-label="Add attribute"]'), "Add attribute");
    await type(
      await waitFor(one<HTMLInputElement>('input[aria-label="New attribute name"]'), "the name"),
      "title",
    );
    const value = await waitFor(
      one<HTMLInputElement>('input[aria-label="New attribute value"]:not(:disabled)'),
      "the value",
    );
    await type(value, "Pay", "Enter");
    await waitFor(one("[data-projection-plan-problem]"), "the problem");
    if (!value.isConnected)
      throw new Error("the new attribute row closed on an edit that sent nothing");
  },
);
/** Replace with text hands the focus to its field, not back to the menu's button. */
export const ReplaceWithText = story({}, async () => {
  const trigger = await waitFor(
    one('button[aria-label="More actions for onClick"]'),
    "onClick's menu",
  );
  trigger.focus();
  press(trigger, "Enter");
  // A menu item takes a key, as a person choosing it from the keyboard.
  const item = await waitFor(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (each) => each.textContent?.trim() === "Replace with text",
      ),
    "Replace with text",
  );
  item.focus();
  press(item, "Enter");
  const field = await focused(
    one('input[aria-label="Text replacing onClick"]'),
    "the replacement field",
  );
  // Past the menu's close: Kobalte focuses its trigger after the close handler, prevented or not.
  await new Promise((resolve) => setTimeout(resolve, 100));
  if (document.activeElement !== field) throw new Error("the focus left the replacement field");
});
/** An instance's element: its assembly part, parameters, slots, child list and append menu. */
export const Instance = story({ facts: ready(CARD) });
/**
 * A child list outside an assembly: Alt+ArrowDown moves the focused child, which keeps the focus
 * at its new place, announced; Alt+ArrowUp on the first child says why it does not move.
 */
export const Reorder = story(
  {
    facts: ready(CARD),
    instance: cast({
      ...INSTANCE,
      record: { ...INSTANCE.record, assembly: undefined },
      assembly: undefined,
    }),
  },
  async () => {
    const row = (key: string) => one(`[data-projection-child="${key}"]`);
    const announced = (text: string) =>
      waitFor(
        () => one("[data-projection-announce]")()?.textContent === text,
        `the announcement "${text}"`,
      );
    const first = await waitFor(row("a1"), "child a1");
    first.focus();
    press(first, "ArrowUp", true);
    await announced("a1 is already first.");
    press(first, "ArrowDown", true);
    // The save is read back: the row is drawn anew at its new place and takes the focus.
    await focused(() => (row("a1")() === first ? null : row("a1")()), "child a1 at its new place");
    await announced("a1 moved to position 2 of 3.");
  },
);
/** A move's definition mode hands the focus to its Done, and Done back to the move's button. */
export const Moves = story({ plan: plans }, async () => {
  await clickWhen(
    one("[data-projection-moves] [data-projection-definition-button]"),
    "Edit definitions",
  );
  (await focused(one("[data-projection-move-definitions] button"), "the mode's Done")).click();
  await focused(
    one("[data-projection-moves] [data-projection-definition-button]"),
    "Edit definitions",
  );
});
export const MoveDefinitions = story({
  plan: plans,
  moveMode: cast({
    label: "Edit definitions: Invoice, 2 uses -> App, once",
    taken: "Invoice, 2 uses -> App, once",
  }),
});
/** Move to hands the focus to the tree, where the keys choose; Esc there ends it. */
export const MoveToChoosing = story(
  { plan: plans },
  async () => {
    await clickWhen(one("[data-projection-move-to-start]"), "Move to");
    const tree = await focused(one<HTMLElement>("[data-projection-structure-tree]"), "the tree");
    // Past a render: nothing takes the focus back from the tree.
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (document.activeElement !== tree) throw new Error("the focus left the tree");
    tree.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(one("[data-projection-move-to-start]"), "Move to");
  },
  true,
);
/** Cancel ends Move to and hands the focus back to Move to. */
export const MoveToCancel = story({ plan: plans }, async () => {
  await clickWhen(one("[data-projection-move-to-start]"), "Move to");
  await clickWhen(one("[data-projection-move-to] button"), "Cancel");
  await focused(one("[data-projection-move-to-start]"), "Move to");
});
export const MoveToChosen = story({
  plan: plans,
  moveTo: {
    phase: "chosen",
    destination: cast<ProjectionStructureRowV1>({ label: { text: "<footer>" } }),
  },
});
/** A tree drag: the dragged row follows the pointer, offset 12 px right and 14 px down. */
export const DragChip: StoryObj<typeof meta> = {
  render: () => <StructureDragChip at={{ x: 120, y: 80, label: "button" }} />,
};
const PALETTE = one("[data-projection-palette-trigger]");
const SEARCH = one<HTMLInputElement>('input[aria-label="Search the catalog"]');
/** Enter on an empty search takes nothing; once typed, it takes the first match and opens its form. */
export const PaletteOpen = story({}, async () => {
  await clickWhen(PALETTE, "Insert");
  const search = await waitFor(SEARCH, "the search");
  await type(search, "", "Enter");
  await new Promise((resolve) => setTimeout(resolve, 100));
  if (one("[data-projection-palette-form]")()) throw new Error("Enter on no search chose an item");
  await type(search, "button", "Enter");
  await waitFor(one("[data-projection-palette-form]"), "the chosen item's form");
  await clickWhen(PALETTE, "Insert");
});
/** Insert with no position: the placement's problem shows under its row; Close hands the focus back. */
export const PaletteForm = story({}, async () => {
  await clickWhen(PALETTE, "Insert");
  await clickWhen(one('[data-projection-palette-item="template"]'), "an element");
  const insert = () =>
    [...document.querySelectorAll<HTMLButtonElement>("[data-projection-palette-form] button")].find(
      (item) => item.textContent?.trim() === "Insert" && !item.disabled,
    );
  await clickWhen(insert, "the form's Insert");
  await waitFor(one('[data-projection-palette-form] [role="alert"]'), "the placement's problem");
  await clickWhen(one('[data-projection-palette-form] button[aria-label="Close"]'), "Close");
  await focused(PALETTE, "the palette's button");
});
/** A saved insert closes the form and hands the focus to the palette's button. */
export const PaletteInsert = story({}, async () => {
  await clickWhen(PALETTE, "Insert");
  await clickWhen(one('[data-projection-palette-item="template"]'), "an element");
  await clickWhen(button("Inside, last", "[data-projection-palette-form]"), "Inside, last");
  await clickWhen(
    () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>("[data-projection-palette-form] button"),
      ].find((item) => item.textContent?.trim() === "Insert" && !item.disabled),
    "the form's Insert",
  );
  await focused(PALETTE, "the palette's button");
});
