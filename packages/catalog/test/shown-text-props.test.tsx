// @vitest-environment jsdom
/**
 * `SHOWN_TEXT_PROPS`: each prop declared `verbatim`, set to a marker, shows as text nodes equal to
 * the marker whole, and in no longer or shorter text; each declared `formatted` shows inside longer
 * text, and never whole. One case per entry, and no entry without one.
 */
import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";

import { SHOWN_TEXT_PROPS } from "../src/shown-text-props";
import {
  AppNav,
  ChoiceAction,
  ConfirmedAction,
  CreateRecordForm,
  DataTable,
  EventCalendar,
  InviteForm,
  RecordListView,
  RecordTimeline,
  SignInForm,
  Statistic,
} from "../src/solid/index";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const MARKER = "Marker 7f3a";
const mounted: Array<{ dispose: () => void }> = [];
const realFetch = globalThis.fetch;
let restoreDom: (() => void) | undefined;

beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  globalThis.fetch = realFetch;
});

async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}

/** Every text node in the document holding the marker. */
function markerTexts(): string[] {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const found: string[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
    if (node.nodeValue?.includes(MARKER) === true) found.push(node.nodeValue);
  return found;
}

const FIELDS = [{ name: "title", label: "Title", input: "text" as const, required: true }];
const ROWS: readonly { id: string; title: string; at: string }[] = [];

/** How to mount each declared prop with the marker, and anything to do before reading the page. */
const CASES: Readonly<
  Record<string, () => { readonly view: () => JSX.Element; readonly then?: () => Promise<void> }>
> = {
  "AppNav.title": () => ({
    view: () => (
      <AppNav title={MARKER} items={[{ label: "Home", href: "/" }]} currentPath={() => "/"} />
    ),
  }),
  "ChoiceAction.label": () => ({
    view: () => (
      <ChoiceAction
        label={MARKER}
        options={[{ value: "todo", label: "To do" }]}
        value="todo"
        run={async () => undefined}
      />
    ),
  }),
  "ConfirmedAction.label": () => ({
    view: () => <ConfirmedAction label={MARKER} confirmation="Do it" run={async () => undefined} />,
  }),
  "CreateRecordForm.label": () => ({
    view: () => (
      <CreateRecordForm dialog label={MARKER} fields={FIELDS} run={async () => undefined} />
    ),
  }),
  "CreateRecordForm.submitLabel": () => ({
    view: () => (
      <CreateRecordForm dialog submitLabel={MARKER} fields={FIELDS} run={async () => undefined} />
    ),
    // The submit button is in the dialog the trigger opens.
    then: async () => {
      const trigger = [...document.body.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "New",
      )!;
      trigger.click();
      await waitUntil(() => document.body.querySelector('[role="dialog"]') !== null);
      await settle();
    },
  }),
  "DataTable.emptyText": () => ({
    view: () => (
      <DataTable data={[]} columns={[{ key: "title", header: "Title" }]} emptyText={MARKER} />
    ),
  }),
  "EventCalendar.emptyText": () => ({
    view: () => (
      <EventCalendar
        data={ROWS}
        getRowId={(row) => row.id}
        dateKey="at"
        titleKey="title"
        initialDate="2026-11"
        emptyText={MARKER}
      />
    ),
  }),
  "InviteForm.heading": () => {
    // The form shows once the accounts route answers that this user may invite.
    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
    return {
      view: () => <InviteForm userId="u1" heading={MARKER} />,
      then: () => waitUntil(() => markerTexts().length > 0),
    };
  },
  "RecordListView.emptyText": () => ({
    view: () => (
      <RecordListView
        page={() => ({ rows: [] })}
        presentation="table"
        titleKey="title"
        columns={[{ key: "title", header: "Title" }]}
        emptyText={MARKER}
      />
    ),
  }),
  "RecordListView.createLabel": () => ({
    view: () => (
      <RecordListView
        page={() => ({ rows: [] })}
        presentation="table"
        titleKey="title"
        columns={[{ key: "title", header: "Title" }]}
        newHint
        createLabel={MARKER}
      />
    ),
  }),
  "RecordTimeline.emptyText": () => ({
    view: () => (
      <RecordTimeline
        data={ROWS}
        getRowId={(row) => row.id}
        dateKey="at"
        titleKey="title"
        emptyText={MARKER}
      />
    ),
  }),
  "SignInForm.heading": () => {
    // The heading shows while the sign-in view loads.
    globalThis.fetch = (() => new Promise(() => undefined)) as typeof fetch;
    return { view: () => <SignInForm returnPath="/arrived" heading={MARKER} /> };
  },
  "Statistic.label": () => ({ view: () => <Statistic label={MARKER} value={1} /> }),
  "Statistic.description": () => ({
    view: () => <Statistic label="Count" value={1} description={MARKER} />,
  }),
};

test("every declared prop has a case, and every case a declared prop", () => {
  expect(
    Object.entries(SHOWN_TEXT_PROPS)
      .flatMap(([component, props]) => Object.keys(props).map((prop) => `${component}.${prop}`))
      .sort(),
  ).toEqual(Object.keys(CASES).sort());
});

test.each(Object.keys(CASES))("%s shows the value as declared", async (name) => {
  const [component, prop] = name.split(".") as [string, string];
  const shown = SHOWN_TEXT_PROPS[component]![prop];
  const { view, then } = CASES[name]!();
  mounted.push(mount(view));
  await settle();
  await then?.();
  const texts = markerTexts();
  expect(texts.length).toBeGreaterThan(0);
  expect(
    texts.every((text) => (shown === "verbatim" ? text === MARKER : text !== MARKER)),
    `${shown}: ${JSON.stringify(texts)}`,
  ).toBe(true);
});
