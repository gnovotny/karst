import { Portal, render, type JSX } from "@solidjs/web";
import {
  IconButton,
  Resizable,
  ResizableHandle,
  ResizablePanel,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@karst/catalog";
import { createEffect, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import {
  AGENT_OVERLAY_EVENT,
  HELM_APPLICATION_MIN_WIDTH,
  HELM_DOCK_SHOWN_ATTRIBUTE,
  HELM_PANEL_PENDING_ATTRIBUTE,
  HELM_PANEL_WIDTH,
  helmEffectiveMode,
  helmPinnedWidth,
  helmPinsAt,
  helmShownWidth,
  holdHelmRaised,
  readAgentOverlay,
  readStoredHelmLayout,
} from "@karst/client-runtime/helm-document";
import {
  Activity,
  Blocks,
  Bot,
  MessageSquare,
  Network,
  PanelLeftOpen,
  RotateCcwClock,
  Terminal,
  Wrench,
  X,
} from "@karst/catalog/icons";
import {
  DOCK_LAUNCHER_HEIGHT,
  DOCK_LAUNCHER_WIDTH,
  dockLauncherPathData,
  dockLayout,
  FRAME,
  FRAME_GLOW,
  FRAME_OUTLINE,
  studioFooterPaths,
  studioHeaderPaths,
} from "./dock-outline";
import { SectionSheet } from "./section-sheet";
import { RESIZE_EASE_CSS, RESIZE_MS, reducedMotion } from "./motion";
import { HelmToaster } from "./helm-toaster";
import { HELM_SHOW_CONVERSATION_EVENT } from "@karst/chat/chat-handoff";
import {
  HELM_SHELL_CHANGED_EVENT,
  HELM_HIDE_EVENT,
  HELM_SHOW_TAB_EVENT,
  HELM_TAB_KEY,
  HELM_TABS,
  helmTabsFor,
  type HelmShowTabDetail,
  type HelmTab,
} from "./helm-shell";
import { readKarstboxFlag } from "./karstbox-flag";
import { GithubIcon, KARST_SOURCE_URL } from "@karst/catalog/internal";
import { OPEN_PROVIDERS_EVENT } from "@karst/chat/settings-events";
import { createHelmAppearance, HELM_OVERLAY_MARKS } from "./helm-theme";
import { quietPointerFocus } from "./pointer-focus";
import { HelmSidePanelHost } from "./side-panel";
import { TabHill } from "./tab-hill";
import { ResourcesFooter } from "./resources-panel";
import { routeResourceSource } from "./resources-route";
import type { KarstboxBridgeHostElement } from "@karst/client-runtime/karstbox-bridge";
import { HELM_STORAGE_KEYS, readStored, writeStored } from "./storage";

// Class strings stay static literals: the UI stylesheet generator scans this source text.

/** Each tab's tooltip and accessible name; the trigger shows only its icon. */
/** The closed launcher's hill (`dock-outline.ts`). */
const LAUNCHER_PATH = dockLauncherPathData();

/**
 * A hill's outline in the frame colour while the agent overlay shows, as the dock's (R12): stroked
 * twice the frame's width under the hill's fill, so its outer half joins the frame's edge, which
 * goes under the raised hill. `mirrored` for the GitHub hill.
 */
function HillFrame(props: { readonly framed: boolean; readonly mirrored?: boolean }): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      data-helm-hill-frame=""
      viewBox={`0 0 ${String(DOCK_LAUNCHER_WIDTH)} ${String(DOCK_LAUNCHER_HEIGHT)}`}
      class={
        props.mirrored === true
          ? "pointer-events-none absolute inset-0 size-full -scale-x-100 overflow-visible transition-opacity duration-150 motion-reduce:transition-none"
          : "pointer-events-none absolute inset-0 size-full overflow-visible transition-opacity duration-150 motion-reduce:transition-none"
      }
      style={{ opacity: props.framed ? "1" : "0", filter: FRAME_GLOW }}
    >
      <path
        d={LAUNCHER_PATH}
        fill="none"
        stroke-width={String(2 * FRAME_OUTLINE)}
        stroke-linejoin="round"
        style={{ stroke: FRAME }}
      />
    </svg>
  );
}

const TAB_LABELS: Record<HelmTab, string> = {
  chat: "Chat",
  projection: "Structure",
  history: "History",
  providers: "AI",
  settings: "Settings",
  logs: "Logs",
  programs: "Programs",
  resources: "Resources",
};

/** Each tab's Lucide icon. */
const TAB_ICONS: Record<HelmTab, () => JSX.Element> = {
  chat: () => <MessageSquare />,
  projection: () => <Network />,
  history: () => <RotateCcwClock />,
  providers: () => <Bot />,
  settings: () => <Wrench />,
  logs: () => <Terminal />,
  programs: () => <Blocks />,
  resources: () => <Activity />,
};

function HelmChrome(props: {
  readonly host: HTMLElement;
  readonly layout: (content: () => JSX.Element) => void;
  readonly application: HTMLElement;
  /** A karstbox editor's page bridge, which the shell leaves on the chrome's host. */
  readonly karstbox: KarstboxBridgeHostElement["karstboxBridge"];
}): JSX.Element {
  const document = props.host.ownerDocument;
  const view = document.defaultView!;
  props.host.setAttribute("aria-label", "Studio");
  const footer = document.createElement("footer");
  footer.setAttribute("data-helm-footer", "");
  props.host.append(footer);
  onCleanup(() => {
    footer.remove();
  });
  // Fixed for the document: the shell marks `<html>` from the bootstrap before this mounts.
  const karstbox = readKarstboxFlag(document);
  const tabs = helmTabsFor(karstbox);
  // The page bridge in karstbox; the Node route's poller, which reads only while watched.
  const resources = karstbox ? props.karstbox : routeResourceSource(document);
  const storedTab = readStored(HELM_TAB_KEY);
  const [tab, setTab] = createSignal<HelmTab>(tabs.find((value) => value === storedTab) ?? "chat");
  const stored = readStoredHelmLayout(readStored);
  // `open` is the stored state the dock and the page read; `shown` keeps Studio on screen while it
  // slides out (`slide`), so the dock starts its glide as the slide starts.
  const [open, setOpenSignal] = createSignal(stored.open);
  const [shown, setShown] = createSignal(stored.open, { ownedWrite: true });
  const setOpen = (next: boolean): void => {
    if (next) setShown(true);
    setOpenSignal(next);
  };
  const [viewport, setViewport] = createSignal(view.innerWidth);
  const resize = (): void => {
    setViewport(view.innerWidth);
  };
  view.addEventListener("resize", resize);
  onCleanup(() => view.removeEventListener("resize", resize));
  // The chrome's own menus and tabs; the guard comes off when the chrome and the panel both unmount.
  onCleanup(quietPointerFocus(document));
  const desktop = (): boolean => helmPinsAt(viewport());
  const [mode, setMode] = createSignal(stored.mode);
  createHelmAppearance(props.host);
  const effectiveMode = () => helmEffectiveMode(mode(), viewport());
  const [width, setWidth] = createSignal(stored.width, { ownedWrite: true });
  // Keep the desktop width while a narrow viewport temporarily forces an overlay.
  const pinnedWidth = (): number => helmPinnedWidth(width(), viewport());
  const sizes = (): number[] => [pinnedWidth() / viewport(), 1 - pinnedWidth() / viewport()];
  // Helm's shown width: the side panel's left edge.
  const shownWidth = (): number => helmShownWidth(width(), effectiveMode(), viewport());
  const sideHost = props.host.querySelector<HTMLElement>(":scope > [data-helm-side]");
  const panels = HELM_TABS.map((value) => {
    const host = props.host.querySelector<HTMLElement>(
      `:scope > [data-${value === "chat" ? "helm" : value}]`,
    )!;
    host.id = `helm-section-${value}`;
    host.setAttribute("role", "tabpanel");
    host.setAttribute("aria-labelledby", `helm-tab-${value}`);
    host.tabIndex = 0;
    return host;
  });
  let launcher: HTMLButtonElement | undefined;
  const buttons = new Map<HelmTab, HTMLButtonElement>();
  // The launcher shows unless a narrow dock shows, which spans the bottom edge and carries Open
  // Studio itself; Helm is closed, so the dock's part is the viewport. A dock holds this mark on
  // `<html>`. Before the first panel mounts, none can show yet: the shell marks that wait.
  const root = document.documentElement;
  const readMarks = (): { readonly dock: boolean; readonly pending: boolean } => ({
    dock: root.hasAttribute(HELM_DOCK_SHOWN_ATTRIBUTE),
    pending: root.hasAttribute(HELM_PANEL_PENDING_ATTRIBUTE),
  });
  const [marked, setMarked] = createSignal(readMarks(), { ownedWrite: true });
  const launcherShown = (): boolean =>
    !marked().pending && (!marked().dock || dockLayout(viewport()) !== "narrow");
  // karstbox's GitHub hill shows where the launcher's corner is free and Studio does not lie over
  // the page: an overlay Studio may span the viewport.
  const githubShown = (): boolean =>
    karstbox && launcherShown() && !(shown() && effectiveMode() === "overlay");
  // While the agent overlay shows (a frame or the follow bar), the hills stand above the frame's
  // layer, as a shown dock does, and the frame colour outlines them.
  const [overlay, setOverlay] = createSignal(readAgentOverlay(document), { ownedWrite: true });
  const overlaid = (): void => {
    setOverlay(readAgentOverlay(document));
  };
  document.addEventListener(AGENT_OVERLAY_EVENT, overlaid);
  onCleanup(() => document.removeEventListener(AGENT_OVERLAY_EVENT, overlaid));
  const framed = (): boolean => overlay().frame !== null || overlay().follow !== null;
  createEffect(
    () => framed() && ((launcherShown() && !shown()) || githubShown()),
    (on) => (on ? holdHelmRaised(document) : undefined),
  );
  if (typeof view.MutationObserver === "function") {
    const marks = new view.MutationObserver(() => setMarked(readMarks()));
    marks.observe(root, {
      attributes: true,
      attributeFilter: [HELM_DOCK_SHOWN_ATTRIBUTE, HELM_PANEL_PENDING_ATTRIBUTE],
    });
    onCleanup(() => marks.disconnect());
  }
  const select = (value: HelmTab): void => {
    setTab(value);
    setOpen(true);
  };
  // Closing Helm focuses the dock's Studio button when a narrow dock shows, else the launcher; the dock
  // places itself after the chrome's change event, so a frame later. The laid-out button: while
  // the page hydrates the standalone panel's hidden dock has one too (`data-helm-standalone`).
  let focusAfterExit = false;
  const focusClosed = (): void => {
    view.requestAnimationFrame(() => {
      const studio = root.hasAttribute(HELM_DOCK_SHOWN_ATTRIBUTE)
        ? [
            ...document.querySelectorAll<HTMLElement>(
              '[data-helm-dock-view] [data-helm-dock-action="studio"]',
            ),
          ].find((button) => {
            const rect = button.getBoundingClientRect();
            return rect.width >= 1 && rect.height >= 1;
          })
        : undefined;
      (studio ?? launcher)?.focus();
    });
  };
  const hide = (): void => {
    focusAfterExit = true;
    setOpen(false);
  };
  // Cancels the request: the chat's model picker says why when nothing opened the panel.
  const providers = (event: Event): void => {
    event.preventDefault();
    select("providers");
    queueMicrotask(() => buttons.get("providers")?.focus());
  };
  const chat = (): void => {
    select("chat");
  };
  const show = (event: Event): void => {
    const value = (event as CustomEvent<HelmShowTabDetail | null>).detail?.tab;
    if (tabs.includes(value as HelmTab)) select(value as HelmTab);
  };
  document.addEventListener(OPEN_PROVIDERS_EVENT, providers);
  document.addEventListener(HELM_HIDE_EVENT, hide);
  document.addEventListener(HELM_SHOW_CONVERSATION_EVENT, chat);
  document.addEventListener(HELM_SHOW_TAB_EVENT, show);
  onCleanup(() => {
    document.removeEventListener(OPEN_PROVIDERS_EVENT, providers);
    document.removeEventListener(HELM_HIDE_EVENT, hide);
    document.removeEventListener(HELM_SHOW_CONVERSATION_EVENT, chat);
    document.removeEventListener(HELM_SHOW_TAB_EVENT, show);
  });
  createEffect(
    () => ({
      tab: tab(),
      open: open(),
      width: width(),
      mode: mode(),
      effectiveMode: effectiveMode(),
    }),
    (state) => {
      props.host.dataset.state = state.open ? "open" : "closed";
      props.host.dataset.tab = state.tab;
      props.host.dataset.mode = state.effectiveMode;
      props.host.style.setProperty("--host-helm-width", `${state.width}px`);
      writeStored(HELM_STORAGE_KEYS.mode, state.mode);
      writeStored(HELM_TAB_KEY, state.tab);
      writeStored(HELM_STORAGE_KEYS.open, String(state.open));
      writeStored(HELM_STORAGE_KEYS.width, String(state.width));
      document.dispatchEvent(new CustomEvent(HELM_SHELL_CHANGED_EVENT));
    },
  );
  createEffect(
    () => ({ tab: tab(), shown: shown(), overlay: effectiveMode() === "overlay" }),
    (state) => {
      panels.forEach((panel, index) => {
        panel.hidden = !state.shown || HELM_TABS[index] !== state.tab;
      });
      footer.hidden = !state.shown;
      // Shown, Studio's element is its surface, under the header and footer as under each section.
      // Gone, it holds only the launcher, which has no fill and takes the pointer again.
      props.host.classList.toggle("bg-sidebar", state.shown);
      props.host.classList.toggle("text-sidebar-foreground", state.shown);
      // Its edge is the dock's outline: pinned, the resize handle draws it; as an overlay, the host.
      props.host.classList.toggle("border-r", state.shown && state.overlay);
      props.host.classList.toggle("border-border", state.shown && state.overlay);
      if (!state.shown) props.host.inert = false;
      if (!state.shown && focusAfterExit) {
        focusAfterExit = false;
        focusClosed();
      }
    },
  );
  // Studio slides in and out at its full width. Pinned, its pane's width grows or shrinks with it,
  // so the page's edge (and the dock) follow Studio's edge; as an overlay it slides over the page.
  // A toggle mid-slide reverses it. Closed, Studio leaves the screen when its slide ends.
  let slides: Animation[] = [];
  const slide = (opening: boolean): void => {
    const running = slides.filter((animation) => animation.playState === "running");
    if (running.length > 0) {
      for (const animation of running) animation.reverse();
      return;
    }
    const pane = props.host.parentElement;
    if (pane === null || typeof pane.animate !== "function" || reducedMotion()) {
      setShown(opening);
      return;
    }
    const studio = shownWidth();
    const timing: KeyframeAnimationOptions = { duration: RESIZE_MS, easing: RESIZE_EASE_CSS };
    const order = (out: Keyframe, home: Keyframe): Keyframe[] =>
      opening ? [out, home] : [home, out];
    const away = `translateX(-${String(studio)}px)`;
    slides =
      effectiveMode() === "pinned"
        ? [
            pane.animate(order({ flexBasis: "0px" }, { flexBasis: `${String(studio)}px` }), timing),
            props.host.animate(
              order(
                { transform: away, minWidth: `${String(studio)}px` },
                { transform: "none", minWidth: `${String(studio)}px` },
              ),
              timing,
            ),
          ]
        : [pane.animate(order({ transform: away }, { transform: "none" }), timing)];
    slides[0]!.addEventListener("finish", () => {
      if (!untrack(open)) setShown(false);
    });
  };
  // The stored state at mount shows at once, and so does a close the side panel asks for: its
  // standalone content replaces Studio at once.
  let mounted = false;
  let closeAtOnce = false;
  // Sliding out, Studio takes no pointer or focus: a button that passes under the cursor would
  // start its tooltip, which would open after Studio hides, with no anchor, in the top-left corner.
  createEffect(open, (now) => {
    if (mounted) {
      props.host.inert = !now;
      if (!now && closeAtOnce) {
        for (const animation of slides) animation.cancel();
        slides = [];
        setShown(false);
      } else slide(now);
    }
    closeAtOnce = false;
    mounted = true;
  });

  props.layout(() => (
    <Resizable
      data-helm-layout=""
      data-state={shown() ? "open" : "closed"}
      data-mode={effectiveMode()}
      style={{ "--host-helm-width": `${width()}px` }}
      sizes={sizes()}
      keyboardDelta={`${HELM_PANEL_WIDTH.step}px`}
      onSizesChange={(next) => {
        if (desktop() && mode() === "pinned" && open() && next.length === 2) {
          setWidth(Math.round(next[0]! * viewport()));
        }
      }}
    >
      <ResizablePanel
        data-helm-pane=""
        initialSize={sizes()[0]}
        minSize={`${HELM_PANEL_WIDTH.min}px`}
        maxSize={`${HELM_PANEL_WIDTH.max}px`}
      >
        {props.host}
      </ResizablePanel>
      <ResizableHandle
        withHandle
        aria-label="Resize Studio"
        aria-orientation="vertical"
        data-helm-shell-resize=""
        // `color` inherits resolved from the page, so the grip icon needs Helm's value set here.
        // Its hit strip is the side panel's: 2 px just inside Studio's edge line. Studio draws the
        // edge line and the hover strip under its footer (`browser-shell/build.mjs`), so the handle
        // draws neither.
        class="bg-transparent text-foreground after:right-full after:left-auto after:w-[2px] after:translate-x-0"
        disabled={!open() || effectiveMode() !== "pinned"}
      />
      <ResizablePanel
        data-application-pane=""
        initialSize={sizes()[1]}
        minSize={`${HELM_APPLICATION_MIN_WIDTH}px`}
      >
        {props.application}
      </ResizablePanel>
    </Resizable>
  ));
  return (
    <>
      <Show
        when={shown()}
        fallback={
          <Show when={launcherShown()}>
            {/* The dock's Chat hill alone, standing on the bottom edge, 12 px of it past the left
              edge; above the dock's standalone side panel, which covers this corner. `size-auto`
              drops the default `size-8`, which an app's stylesheet could put over the height. */}
            <IconButton
              ref={launcher}
              variant="unstyled"
              class="relative z-60 -ml-[12px] block size-auto h-[42px] w-[100px] rounded-t-3xl text-muted-foreground transition-colors hover:text-sidebar-foreground"
              label="Studio"
              tooltipMarks={HELM_OVERLAY_MARKS}
              aria-expanded="false"
              data-helm-shell-action="open"
              onClick={() => {
                setOpen(true);
                queueMicrotask(() => buttons.get(tab())?.focus());
              }}
            >
              <HillFrame framed={framed()} />
              <svg
                aria-hidden="true"
                viewBox={`0 0 ${String(DOCK_LAUNCHER_WIDTH)} ${String(DOCK_LAUNCHER_HEIGHT)}`}
                class="absolute inset-0 size-full overflow-visible drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)] dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]"
              >
                <path d={LAUNCHER_PATH} stroke-width="1" class="fill-sidebar stroke-border" />
              </svg>
              <PanelLeftOpen class="absolute top-[13px] left-[30px] size-4" />
            </IconButton>
          </Show>
        }
      >
        {/* The header is a dock-like sheet around the tab group, 12 px past it as above and below,
          ending in a floating dock's bottom-right corner (`studioHeaderPaths`), in the page's background. It floats over the
          panels' top 60 px, which reach Studio's top beside it (`browser-shell/build.mjs`). */}
        <div data-helm-header="">
          <SectionSheet paths={studioHeaderPaths} surface="page" />
          {/* At most as wide as at Studio's standard 520 px width, where Undo and Redo once sat beside them. */}
          <Tabs
            value={tab()}
            onChange={(value) => select(value as HelmTab)}
            class="min-w-0 max-w-[428px] flex-1"
          >
            <TabsList
              aria-label="Studio sections"
              class={
                tabs.length === 8
                  ? "grid w-full grid-cols-8 gap-1 [&>[role=presentation]]:hidden"
                  : "grid w-full grid-cols-7 gap-1 [&>[role=presentation]]:hidden"
              }
            >
              <TabHill tabs={tabs} selected={tab()} icon={(value) => TAB_ICONS[value]()} />
              <For each={tabs}>
                {(value) => (
                  <Tooltip placement="bottom">
                    <TooltipTrigger
                      as={(trigger: Record<string, unknown>) => (
                        <TabsTrigger value={value} {...trigger} />
                      )}
                      ref={(element: HTMLButtonElement) => {
                        buttons.set(value, element);
                      }}
                      id={`helm-tab-${value}`}
                      aria-controls={`helm-section-${value}`}
                      aria-label={TAB_LABELS[value]}
                      data-helm-tab={value}
                      class="min-w-0 px-1 [&_svg]:size-4"
                    >
                      {TAB_ICONS[value]()}
                    </TooltipTrigger>
                    <TooltipContent data-helm-overlay="">{TAB_LABELS[value]}</TooltipContent>
                  </Tooltip>
                )}
              </For>
            </TabsList>
          </Tabs>
        </div>
      </Show>
      <Show when={githubShown()}>
        {/* A body child marked as a Helm overlay, so it takes Helm's styles, theme and stacking. */}
        <Portal mount={document.body}>
          <Tooltip placement="top">
            <TooltipTrigger
              as={(trigger: Record<string, unknown>) => (
                <a
                  {...trigger}
                  href={KARST_SOURCE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-helm-overlay=""
                  data-helm-github=""
                  class="fixed -right-[12px] bottom-0 block h-[42px] w-[100px] rounded-t-3xl text-muted-foreground transition-colors outline-none hover:text-sidebar-foreground focus-visible:text-sidebar-foreground"
                />
              )}
              aria-label="Github"
            >
              <HillFrame framed={framed()} mirrored />
              <svg
                aria-hidden="true"
                viewBox={`0 0 ${String(DOCK_LAUNCHER_WIDTH)} ${String(DOCK_LAUNCHER_HEIGHT)}`}
                class="absolute inset-0 size-full -scale-x-100 overflow-visible drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)] dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]"
              >
                <path d={LAUNCHER_PATH} stroke-width="1" class="fill-sidebar stroke-border" />
              </svg>
              <GithubIcon class="absolute top-[13px] right-[30px] size-4" />
            </TooltipTrigger>
            <TooltipContent {...HELM_OVERLAY_MARKS}>Github</TooltipContent>
          </Tooltip>
        </Portal>
      </Show>
      <Portal mount={footer}>
        {/* Its top edge ends in the dock's top-right, meeting Studio's edge (`studioFooterPaths`). */}
        {/* Above the header (z-20), Studio's edge line and hover strip (z-index 25) and the side
          panels (z-50), which its jut covers. */}
        <div data-helm-footer-row="">
          <SectionSheet paths={studioFooterPaths} />
          {/* Machine and Karst figures; mounted only while Helm is open. */}
          <Show when={shown() ? resources : undefined}>
            {(bridge) => <ResourcesFooter bridge={bridge()} onOpen={() => select("resources")} />}
          </Show>
          {/* Each Helm panel portals its link status here: a fixed row, so a status never moves the panel. */}
          <div data-helm-footer-status="" class="flex min-w-0 flex-1 justify-center" />
          <Show when={desktop()}>
            <IconButton
              size="icon"
              variant="unstyled"
              label="Pin panel"
              tooltip={mode() === "pinned" ? "Unpin panel (overlay)" : "Pin panel (side by side)"}
              tooltipMarks={HELM_OVERLAY_MARKS}
              aria-pressed={mode() === "pinned" ? "true" : "false"}
              data-helm-shell-action="pin"
              onClick={() => setMode(mode() === "pinned" ? "overlay" : "pinned")}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill={mode() === "pinned" ? "currentColor" : "none"}
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M12 17v5M9 3h6l-1 6 4 4v3H6v-3l4-4-1-6Z" />
              </svg>
            </IconButton>
          </Show>
          <IconButton
            size="icon-lg"
            variant="unstyled"
            label="Close"
            // Lucide's X fills half its box: at 28 px it stands a little larger than the footer's
            // other glyphs, with their 16 px icons' stroke (2 of 24 units at 16 px).
            class="[&_svg]:stroke-[1.14]"
            tooltipMarks={HELM_OVERLAY_MARKS}
            aria-expanded="true"
            data-helm-shell-action="hide"
            onClick={hide}
          >
            <X class="size-7" />
          </IconButton>
        </div>
      </Portal>
      <HelmToaster />
      {sideHost === null ? null : (
        <Portal mount={sideHost}>
          <HelmSidePanelHost
            host={sideHost}
            closeHelm={() => {
              closeAtOnce = true;
              setOpen(false);
            }}
            helmOpen={open}
            helmShown={shown}
            helmWidth={shownWidth}
            viewport={viewport}
          />
        </Portal>
      )}
    </>
  );
}

/** The chrome outlives application changes; switching tabs keeps every section mounted. */
export function mountHelmChrome(element: HTMLElement): () => void {
  const host = element.parentElement!;
  const document = host.ownerDocument;
  const application = document.querySelector<HTMLElement>("body > div[data-project-application]");
  if (application === null) throw new Error("Helm requires the project application mount");
  const layout = document.createElement("div");
  layout.setAttribute("data-project-layout", "");
  host.before(layout);
  // Adopt the parsed shell nodes once. Mode changes only change layout; neither tree remounts.
  let layoutContent!: () => JSX.Element;
  const dispose = render(
    () => (
      <HelmChrome
        host={host}
        layout={(content) => {
          layoutContent = content;
        }}
        application={application}
        karstbox={(element as KarstboxBridgeHostElement).karstboxBridge}
      />
    ),
    element,
  );
  const disposeLayout = render(layoutContent, layout);
  return () => {
    layout.before(host, application);
    disposeLayout();
    dispose();
    layout.remove();
  };
}
