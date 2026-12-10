// The panel tab hill (dock design R25): Studio's tab bar with the hill it ships (`TabHill`,
// `tab-hill.tsx`, as `helm-chrome.tsx` draws it) beside the primary pill the hill replaced. The
// hill slides in 230 ms on an ease-out curve, spreading, sinking a little and leaning toward the tab
// it goes to. A light copy of the icons clipped to the hill colours each icon pixel by whether the
// hill covers it, so an icon half over the hill's edge is light on it and dark off it. Under
// reduced motion the hill jumps.
import type { JSX } from "@solidjs/web";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { Tabs, TabsList, TabsTrigger } from "@karst/catalog";
import { createSignal, For, onSettled } from "solid-js";

import { TabHill } from "./tab-hill";

const meta = { title: "Helm/Panel tab hill" } satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const svg = (children: JSX.Element): JSX.Element => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    {children}
  </svg>
);

/** `helm-chrome.tsx`'s tab icons (Lucide, ISC) and labels, in its order. */
const TABS: readonly (readonly [string, string, () => JSX.Element])[] = [
  [
    "chat",
    "Chat",
    () =>
      svg(
        <path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" />,
      ),
  ],
  [
    "projection",
    "Structure",
    () =>
      svg(
        <>
          <rect x="16" y="16" width="6" height="6" rx="1" />
          <rect x="2" y="16" width="6" height="6" rx="1" />
          <rect x="9" y="2" width="6" height="6" rx="1" />
          <path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3" />
          <path d="M12 12V8" />
        </>,
      ),
  ],
  [
    "history",
    "History",
    () =>
      svg(
        <>
          <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l4 2" />
        </>,
      ),
  ],
  [
    "providers",
    "AI",
    () =>
      svg(
        <>
          <path d="M12 8V4H8" />
          <rect width="16" height="12" x="4" y="8" rx="2" />
          <path d="M2 14h2" />
          <path d="M20 14h2" />
          <path d="M15 13v2" />
          <path d="M9 13v2" />
        </>,
      ),
  ],
  [
    "settings",
    "Settings",
    () =>
      svg(
        <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z" />,
      ),
  ],
  [
    "logs",
    "Logs",
    () =>
      svg(
        <>
          <path d="M12 19h8" />
          <path d="m4 17 6-6-6-6" />
        </>,
      ),
  ],
  [
    "resources",
    "Resources",
    () =>
      svg(
        <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />,
      ),
  ],
];

/** The panel's header row, as `helm-chrome.tsx` lays it out, 400 px wide. */
function HeaderRow(props: { readonly children: JSX.Element }): JSX.Element {
  return (
    <div
      data-helm=""
      class="bg-sidebar font-sans text-sidebar-foreground"
      style={{ width: "400px" }}
    >
      <div class="flex h-15 shrink-0 items-center gap-1 border-b border-sidebar-border px-3">
        {props.children}
      </div>
    </div>
  );
}

const VALUES = TABS.map(([value]) => value);
const ICONS = new Map(TABS.map(([value, , icon]) => [value, icon]));

/** The tab triggers; `pill` colours the selected icon primary-foreground, as the old bar did. */
function Triggers(props: { readonly pill?: boolean }): JSX.Element {
  return (
    <For each={TABS}>
      {([value, label, icon]) => (
        <TabsTrigger
          value={value}
          aria-label={label}
          class={
            props.pill === true
              ? "min-w-0 px-1 [&_svg]:size-4 data-[selected]:text-primary-foreground"
              : "min-w-0 px-1 [&_svg]:size-4"
          }
        >
          {icon()}
        </TabsTrigger>
      )}
    </For>
  );
}

/** The shipped bar: the hill stands behind the selected icon. */
function HillBar(): JSX.Element {
  const [tab, setTab] = createSignal("chat");
  return (
    <HeaderRow>
      <Tabs value={tab()} onChange={setTab} class="min-w-0 flex-1">
        <TabsList
          aria-label="Studio sections"
          class="grid w-full grid-cols-7 gap-1 [&>[role=presentation]]:hidden"
        >
          <TabHill tabs={VALUES} selected={tab()} icon={(value) => ICONS.get(value)!()} />
          <Triggers />
        </TabsList>
      </Tabs>
    </HeaderRow>
  );
}

/**
 * The old bar: the primary pill slides to the selected tab. Helm's generated stylesheet no longer
 * holds the pill's `bg-primary` selector, so the story colours the pill itself.
 */
function PillBar(): JSX.Element {
  const [tab, setTab] = createSignal("chat");
  let wrapper: HTMLDivElement | undefined;
  onSettled(() => {
    const pill = wrapper?.querySelector<HTMLElement>("[role=tablist] > [role=presentation]");
    if (pill != null) pill.style.backgroundColor = "var(--color-primary)";
  });
  return (
    <HeaderRow>
      <div
        ref={(element: HTMLDivElement) => {
          wrapper = element;
        }}
        class="min-w-0 flex-1"
      >
        <Tabs value={tab()} onChange={setTab}>
          <TabsList aria-label="Studio sections" class="grid w-full grid-cols-7 gap-1">
            <Triggers pill />
          </TabsList>
        </Tabs>
      </div>
    </HeaderRow>
  );
}

function Compare(): JSX.Element {
  const label = (text: string): JSX.Element => (
    <div style={{ "font-size": "var(--text-xs)", color: "var(--color-muted-foreground)" }}>
      {text}
    </div>
  );
  return (
    <div style={{ display: "grid", gap: "12px", padding: "24px", "justify-content": "start" }}>
      {label("Shipped: the hill, the icons' light copy clipped to it")}
      <HillBar />
      {label("Old: the primary pill")}
      <PillBar />
    </div>
  );
}

/** Click through the tabs of each bar; arrow keys move along them as in Studio. */
export const Compared: Story = {
  render: () => <Compare />,
};

/** The same in Helm's dark theme. */
export const ComparedDark: Story = {
  name: "Compared, dark",
  globals: { scheme: "dark" },
  render: () => <Compare />,
};
