// THROWAWAY PROBE — do real third-party Solid 2.0 packages run on an instrumented fork?
// Subjects: @solidjs/router@2.0.1, @kobalte/core@2.1.0,
// @solid-primitives/event-listener@3.0.0 and @floating-ui/dom@1.8.0.
// The app itself is scaffolding; the third-party code is the thing under test.

import { createSignal, createEffect, createMemo } from "solid-js";
import { render } from "@solidjs/web";
import {
  createRouter,
  defineRoutes,
  memoryHistory,
  useParams,
  useNavigate,
  useSearchParams,
  useLocation,
} from "@solidjs/router";
import * as Dialog from "@kobalte/core/dialog";
import * as Checkbox from "@kobalte/core/checkbox";
import * as Accordion from "@kobalte/core/accordion";
import * as Popover from "@kobalte/core/popover";
import { createEventListener } from "@solid-primitives/event-listener";
import { computePosition, offset } from "@floating-ui/dom";

// Ordered, observable trace of what the reactive graph did. Effect ORDER is the
// point: a DOM snapshot alone would hide a scheduling divergence.
export const TRACE = [];
// MUST return undefined: in Solid 2.0 the apply phase's return value is taken as
// a cleanup, so returning Array#push's number crashes later in disposeChildren.
const t = (...parts) => {
  TRACE.push(parts.join(" "));
};

function Home() {
  const loc = useLocation();
  createEffect(
    () => loc.pathname,
    (p) => t("effect:home:path", p),
  );
  return (
    <div id="home">
      <h1>home</h1>
      <a href="/items/42" id="link-item">
        go to item 42
      </a>
    </div>
  );
}

function Item() {
  const params = useParams();
  const nav = useNavigate();
  const shout = createMemo(() => String(params.id).toUpperCase());
  createEffect(
    () => shout(),
    (s) => t("effect:item:memo", s),
  );
  return (
    <div id="item">
      <span id="item-id">{params.id}</span>
      <span id="item-shout">{shout()}</span>
      <button id="to-search" onClick={() => nav("/search?q=widget&page=2")}>
        search
      </button>
    </div>
  );
}

function Search() {
  const [sp, setSp] = useSearchParams();
  createEffect(
    () => sp.q,
    (q) => t("effect:search:q", q),
  );
  return (
    <div id="search">
      <span id="q">{sp.q}</span>
      <span id="page">{sp.page}</span>
      <button id="bump" onClick={() => setSp({ page: "3" })}>
        bump
      </button>
    </div>
  );
}

function DirectPackageInteractions() {
  const [eventCount, setEventCount] = createSignal(0);
  const [positionResult, setPositionResult] = createSignal("pending");
  const [useLeft, setUseLeft] = createSignal(true);
  const [left, setLeft] = createSignal(0);
  const [right, setRight] = createSignal(0);
  let reference;
  let floating;

  const conditional = createMemo(() => {
    const branch = useLeft() ? "left" : "right";
    const value = branch === "left" ? left() : right();
    t("memo:conditional", branch, String(value));
    return `${branch}:${value}`;
  });

  createEventListener(window, "karst-probe", () => {
    setEventCount((count) => count + 1);
  });

  const position = async () => {
    const result = await computePosition(reference, floating, {
      placement: "bottom",
      middleware: [offset(4)],
    });
    setPositionResult(`${result.placement}:${result.x}:${result.y}`);
  };

  return (
    <div id="direct-package-interactions">
      <button
        id="primitive-event-dispatch"
        onClick={() => window.dispatchEvent(new CustomEvent("karst-probe"))}
      >
        dispatch primitive event
      </button>
      <span id="primitive-event-count">{eventCount()}</span>
      <button id="conditional-switch" onClick={() => setUseLeft(false)}>
        switch conditional producer
      </button>
      <button id="conditional-old-write" onClick={() => setLeft((value) => value + 1)}>
        write retired producer
      </button>
      <button id="conditional-new-write" onClick={() => setRight((value) => value + 1)}>
        write active producer
      </button>
      <span id="conditional-value">{conditional()}</span>
      <button id="floating-reference" ref={reference} onClick={position}>
        position floating element
      </button>
      <div id="floating-target" ref={floating}>
        <span id="floating-position-result">{positionResult()}</span>
      </div>
    </div>
  );
}

// Kobalte lives on every route so one mount exercises it alongside routing.
function Widgets() {
  const [open, setOpen] = createSignal(false);
  const [checked, setChecked] = createSignal(false);
  createEffect(
    () => open(),
    (o) => t("effect:dialog:open", String(o)),
  );
  createEffect(
    () => checked(),
    (c) => t("effect:checkbox", String(c)),
  );

  return (
    <div id="widgets">
      <Dialog.Root open={open()} onOpenChange={setOpen}>
        <Dialog.Trigger id="dlg-trigger">open dialog</Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay id="dlg-overlay" />
          <Dialog.Content id="dlg-content">
            <Dialog.Title id="dlg-title">the title</Dialog.Title>
            <Dialog.Description id="dlg-desc">the description</Dialog.Description>
            <Dialog.CloseButton id="dlg-close">close</Dialog.CloseButton>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Checkbox.Root id="cb-root" checked={checked()} onChange={setChecked}>
        <Checkbox.Input id="cb-input" />
        <Checkbox.Control id="cb-control">
          <Checkbox.Indicator id="cb-indicator">x</Checkbox.Indicator>
        </Checkbox.Control>
        <Checkbox.Label id="cb-label">accept</Checkbox.Label>
      </Checkbox.Root>

      <Accordion.Root id="acc-root" collapsible>
        <Accordion.Item value="one" id="acc-item-one">
          <Accordion.Header>
            <Accordion.Trigger id="acc-trigger-one">first</Accordion.Trigger>
          </Accordion.Header>
          <Accordion.Content id="acc-content-one">first body</Accordion.Content>
        </Accordion.Item>
        <Accordion.Item value="two" id="acc-item-two">
          <Accordion.Header>
            <Accordion.Trigger id="acc-trigger-two">second</Accordion.Trigger>
          </Accordion.Header>
          <Accordion.Content id="acc-content-two">second body</Accordion.Content>
        </Accordion.Item>
      </Accordion.Root>

      <Popover.Root>
        <Popover.Trigger id="pop-trigger">open popover</Popover.Trigger>
        <Popover.Portal>
          <Popover.Content id="pop-content">
            <Popover.Arrow />
            <Popover.Title id="pop-title">popover title</Popover.Title>
            <Popover.CloseButton id="pop-close">x</Popover.CloseButton>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <DirectPackageInteractions />
    </div>
  );
}

const routes = defineRoutes([
  { path: "/", component: Home },
  { path: "/items/:id", component: Item },
  { path: "/search", component: Search },
]);

export function mount(el) {
  const history = memoryHistory("/");
  const Router = createRouter({ routes, history, preloadLinks: false });
  const dispose = render(
    () => (
      <Router>
        {(props) => (
          <div id="app">
            <div id="outlet">{props.children}</div>
            <Widgets />
          </div>
        )}
      </Router>
    ),
    el,
  );
  return { dispose, history };
}
