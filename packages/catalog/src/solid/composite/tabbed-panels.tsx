import type { JSX } from "@solidjs/web";
import {
  children,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  useContext,
  type Accessor,
} from "solid-js";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";

interface Panel {
  readonly id: string;
  readonly label: Accessor<string>;
  readonly element: Accessor<HTMLElement | undefined>;
}

interface PanelsScope {
  readonly panels: ReadonlyMap<string, Panel>;
  readonly selected: Accessor<string | undefined>;
  readonly select: (id: string | undefined) => void;
  readonly register: (
    label: Accessor<string>,
    element: Accessor<HTMLElement | undefined>,
  ) => string;
}

const PanelsContext = createContext<PanelsScope>();
let nextPanelsId = 0;

type TabbedPanelsProps = {
  /** One TabPanel per tab, in display order. */
  readonly children: JSX.Element;
};

type TabPanelProps = {
  /** Text shown on this panel's tab. Labels need not be unique. */
  readonly label: string;
  /** Content shown while this panel is selected. */
  readonly children: JSX.Element;
};

/** Resolve each child once, then derive trigger order from those same child elements. */
const PanelLayout = (props: TabbedPanelsProps): JSX.Element => {
  const scope = useContext(PanelsContext);
  const resolved = children(() => props.children);
  const ordered = createMemo(() => {
    const elements = resolved.toArray();
    const panels = [...scope.panels.values()];
    return elements.flatMap((element) => panels.filter((panel) => panel.element() === element));
  });
  createEffect(
    () => ({ panels: ordered(), selected: scope.selected() }),
    ({ panels, selected }) => {
      if (!panels.some((panel) => panel.id === selected)) scope.select(panels[0]?.id);
    },
  );
  // The catalog Tabs, whose pill slides between triggers; Kobalte owns the tab roles and the
  // arrow, Home and End keys.
  return (
    <>
      <TabsList aria-label="Panels">
        <For each={ordered()}>
          {(panel) => <TabsTrigger value={panel.id}>{panel.label()}</TabsTrigger>}
        </For>
      </TabsList>
      {resolved()}
    </>
  );
};

/** Tabs whose triggers and identities come from their TabPanel children. */
const TabbedPanels = (props: TabbedPanelsProps): JSX.Element => {
  const panels = new Map<string, Panel>();
  const [selected, select] = createSignal<string | undefined>(undefined);
  const prefix = `host-panels-${nextPanelsId++}`;
  let nextId = 0;
  const scope: PanelsScope = {
    panels,
    selected,
    select,
    register(label, element) {
      const id = `${prefix}-${nextId++}`;
      panels.set(id, { id, label, element });
      onCleanup(() => panels.delete(id));
      return id;
    },
  };
  return (
    <PanelsContext value={scope}>
      <Tabs value={selected()} onChange={select}>
        <PanelLayout>{props.children}</PanelLayout>
      </Tabs>
    </PanelsContext>
  );
};

/** One labeled panel; its owning TabbedPanels supplies the matching trigger. */
const TabPanel = (props: TabPanelProps): JSX.Element => {
  const scope = useContext(PanelsContext);
  let element: HTMLElement | undefined;
  const id = scope.register(
    () => props.label,
    () => element,
  );
  return (
    <div
      class="contents"
      ref={(node) => {
        element = node;
      }}
    >
      {/* The panel enters over 160 ms on the ease-out curve. */}
      <TabsContent value={id} class="duration-160 ease-out">
        {props.children}
      </TabsContent>
    </div>
  );
};

export { TabbedPanels, TabPanel };
export type { TabbedPanelsProps, TabPanelProps };
