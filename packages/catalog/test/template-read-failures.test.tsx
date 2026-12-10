// @vitest-environment jsdom
/**
 * A library template whose own output reads a query beside a `Loading` holds a native `Errored`
 * around it: a failed read shows `ErrorState` ("Something went wrong.", plain text, Try again) in
 * place of that section only, the content beside it stays, and Try again shows the loaded section.
 * The `Boundary` template's fallback is `ErrorState` too, so no `KST_` code reaches the page.
 * `UserMenu` and `InviteMember` leave the user read to their views, which hold a compact one.
 * `hole`, `instanceKey`, `karst/auth` and `karst/db` stand in for the fill and the server.
 */
import type { JSX } from "@solidjs/web";
import { createRouter, memoryHistory, query } from "@solidjs/router";
import { createMemo, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { withLiveRefresh } from "karst/reactive-data";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const holes = vi.hoisted(() => ({ values: {} as Record<string, unknown>, keys: 0 }));
vi.mock("karst/templates", () => ({
  hole: (name: string) => holes.values[name],
  instanceKey: () => `Read i:${holes.keys++};`,
  optionalMember: (enabled: boolean | undefined, value: unknown) => (enabled ? value : undefined),
}));
/** While `offline`, every read rejects as a request that got no answer does inside Karst. */
const db = vi.hoisted(() => {
  const state = {
    offline: false,
    rows: [] as Record<string, unknown>[],
    answer<T>(value: T): T {
      if (state.offline)
        throw Object.assign(
          new Error("KST_SERVER_OPERATION_OUTCOME_UNKNOWN: The request got no answer."),
          { code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN" },
        );
      return value;
    },
  };
  return state;
});
vi.mock("karst/db", () => ({
  count: async () => db.answer(db.rows.length),
  aggregate: async () => db.answer([{ value: db.rows.length * 10 }]),
  find: async () => db.answer(db.rows.map((row) => ({ ...row }))),
  create: async () => undefined,
  update: async () => undefined,
  relationshipOptions: async () => [],
}));
/** The signed-in user `currentUser` answers with, while the server answers. */
const auth = vi.hoisted(() => ({
  user: null as { id: string; name: string; email: string } | null,
}));
vi.mock("karst/auth", () => ({ currentUser: () => db.answer(auth.user) }));
/** While `badZone`, the chart's loader refuses the time zone, as on a server whose ICU lacks it. */
const zone = vi.hoisted(() => ({ badZone: false }));
vi.mock("karst/catalog/logic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/logic/index")>();
  return {
    ...actual,
    dateBucketKeys: ((timeZone: unknown, bucket: "day" | "week" | "month") =>
      actual.dateBucketKeys(
        zone.badZone ? "Not/AZone" : timeZone,
        bucket,
      )) as typeof actual.dateBucketKeys,
  };
});

const { CountCard } = await import("../src/templates/count-card");
const { AggregateCard } = await import("../src/templates/aggregate-card");
const { DashboardPage } = await import("../src/templates/dashboard-page");
const { CollectionChart } = await import("../src/templates/collection-chart");
const { RecordKanban } = await import("../src/templates/record-kanban");
const { DataSource } = await import("../src/templates/data-source");
const { RecordComments } = await import("../src/templates/record-comments");
const { RelatedRecordList } = await import("../src/templates/related-record-list");
const { Boundary } = await import("../src/templates/boundary");
const { AppShellNav } = await import("../src/templates/app-shell-nav");
const { UserMenu } = await import("../src/templates/user-menu");
const { InviteMember } = await import("../src/templates/invite-member");

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  query.clear();
  db.offline = false;
  auth.user = null;
});

const driver = { subscribe: () => () => {} };

/** `view` under a Router and the live refresh driver, beside a sibling the failure must leave. */
async function render(view: () => JSX.Element): Promise<HTMLElement> {
  const Router = createRouter({
    history: memoryHistory(),
    routes: [
      {
        path: "/",
        component: () =>
          withLiveRefresh.Context({
            value: { revision: 1, refresh: driver },
            get children() {
              return (
                <>
                  <p data-testid="beside">beside</p>
                  {view()}
                </>
              );
            },
          }),
      },
    ],
  });
  const shown = mount(() => <Router />);
  mounted.push(shown);
  for (let i = 0; i < 3; i += 1) {
    flush();
    await tick();
  }
  return shown.host;
}

const tickets = [
  { id: "t1", title: "Printer jams", status: "open", _label: "Printer jams" },
  { id: "t2", title: "Login fails", status: "resolved", _label: "Login fails" },
];

/**
 * Offline, the section shows `ErrorState` and nothing of its own (`gone`), beside the sibling and,
 * for a page, its heading (`kept`); online again, Try again shows `loaded`.
 */
async function expectContained(
  view: () => JSX.Element,
  loaded: (host: HTMLElement) => boolean,
  options: { readonly kept?: string; readonly gone?: string; readonly compact?: boolean } = {},
): Promise<void> {
  db.rows = tickets;
  db.offline = true;
  const host = await render(view);
  await waitUntil(() => host.querySelector('[data-slot="error-state"]') !== null);
  const failed = host.querySelector('[data-slot="error-state"]')!;
  expect(failed.textContent).toBe("Something went wrong.Could not reach the server.Try again");
  if (options.compact === true) expect(failed.classList).toContain("flex-row");
  expect(host.textContent).not.toContain("KST_");
  expect(host.querySelector('[data-testid="beside"]')?.textContent).toBe("beside");
  if (options.kept !== undefined) expect(host.textContent).toContain(options.kept);
  if (options.gone !== undefined) expect(host.textContent).not.toContain(options.gone);
  db.offline = false;
  [...failed.querySelectorAll("button")]
    .find((button) => button.textContent === "Try again")!
    .click();
  await waitUntil(() => loaded(host));
  expect(host.querySelector('[data-slot="error-state"]')).toBeNull();
  expect(host.querySelector('[data-testid="beside"]')?.textContent).toBe("beside");
}

test("a stat card's failed read shows ErrorState in its place, and Try again shows the value", async () => {
  holes.values = { collection: "tickets", label: "Tickets" };
  await expectContained(
    () => <CountCard />,
    (host) => host.textContent!.includes("Tickets2"),
  );
  query.clear();
  while (mounted.length > 0) mounted.pop()!.dispose();
  holes.values = { collection: "tickets", label: "Points", valueField: "points" };
  await expectContained(
    () => <AggregateCard />,
    (host) => host.textContent!.includes("Points20"),
  );
});

test("a dashboard's failed counts show ErrorState under its heading, and Try again shows the cards", async () => {
  holes.values = {
    collection: "tickets",
    title: "Support dashboard",
    counts: [{ label: "All tickets" }],
  };
  await expectContained(
    () => <DashboardPage />,
    (host) => host.textContent!.includes("All tickets2"),
    { kept: "Support dashboard", gone: "All tickets" },
  );
});

test("a chart's failed read shows ErrorState in its place, and Try again draws the chart", async () => {
  holes.values = { collection: "tickets", groupField: "status", label: "Tickets", kind: "bar" };
  await expectContained(
    () => <CollectionChart />,
    (host) => host.querySelector(".h-80") !== null,
  );
});

test("a chart's time zone refusal shows ErrorState with no KST_ code and no Try again", async () => {
  holes.values = { collection: "tickets", groupField: "status", label: "Tickets", kind: "bar" };
  db.rows = tickets;
  zone.badZone = true;
  try {
    const host = await render(() => <CollectionChart />);
    await waitUntil(() => host.querySelector('[data-slot="error-state"]') !== null);
    expect(host.querySelector('[data-slot="error-state"]')!.textContent).toBe(
      "Something went wrong.",
    );
    expect(host.textContent).not.toContain("KST_");
    expect(host.querySelector(".h-80")).toBeNull();
  } finally {
    zone.badZone = false;
  }
});

test("a board's failed read shows ErrorState in its place, and Try again shows the cards", async () => {
  holes.values = {
    collection: "tickets",
    statusField: "status",
    columnOrder: ["open", "resolved"],
    titleField: "title",
  };
  await expectContained(
    () => <RecordKanban />,
    (host) => host.textContent!.includes("Printer jams"),
  );
});

test("a data source's failed read shows ErrorState in its views' place, and Try again shows them", async () => {
  holes.values = { collection: "tickets" };
  // A getter: the views render where DataSource places them, as a fill writes them.
  Object.defineProperty(holes.values, "views", {
    get: () => [<p data-testid="views">views</p>],
  });
  await expectContained(
    () => <DataSource />,
    (host) => host.querySelector('[data-testid="views"]') !== null,
  );
});

test("a record section's failed read shows ErrorState in its place, and Try again shows it", async () => {
  const selected = () => "c1";
  holes.values = {
    collection: "customers",
    relatedCollection: "notes",
    parentField: "customerId",
    bodyField: "title",
    id: selected,
  };
  await expectContained(
    () => <RecordComments />,
    (host) => host.textContent!.includes("Printer jams"),
  );
  query.clear();
  while (mounted.length > 0) mounted.pop()!.dispose();
  holes.values = {
    collection: "customers",
    relatedCollection: "tickets",
    parentField: "customerId",
    title: "Tickets",
    columns: [{ key: "title", header: "Title" }],
    id: selected,
  };
  // The heading stays while the rows fail; only its count waits for them.
  await expectContained(
    () => <RelatedRecordList />,
    (host) =>
      host.textContent!.includes("Tickets (2)") && host.textContent!.includes("Login fails"),
    { kept: "Tickets", gone: "Printer jams" },
  );
});

test("Boundary shows ErrorState for its content's failure, with no KST_ code, and Try again reruns it", async () => {
  const Content = () => {
    const value = createMemo(async () => db.answer("Loaded content"));
    return <p>{value()}</p>;
  };
  holes.values = {};
  Object.defineProperty(holes.values, "content", { get: () => <Content /> });
  await expectContained(
    () => <Boundary />,
    (host) => host.textContent!.includes("Loaded content"),
  );
});

// The account sits in the shell's navigation, outside a page's boundary: its failed user read
// must leave the links, and show a compact ErrorState that fits the sidebar's foot.
test("a failed user read in the navigation keeps its links and shows a compact ErrorState; Try again shows the user", async () => {
  auth.user = { id: "u1", name: "Ada", email: "a@x.test" };
  holes.values = { title: "Desk", items: [{ label: "Tickets", href: "/tickets" }] };
  Object.defineProperty(holes.values, "account", { get: () => <UserMenu /> });
  await expectContained(
    () => <AppShellNav />,
    (host) => host.querySelector("[data-user-menu-label]")?.textContent === "Ada",
    { kept: "Tickets", compact: true },
  );
});

test("the invite form's failed user read shows a compact ErrorState, and Try again shows an admin the form", async () => {
  const priorFetch = globalThis.fetch;
  // The gateway answers the status command: this user may invite.
  globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
  try {
    auth.user = { id: "u1", name: "Ada", email: "a@x.test" };
    holes.values = {};
    await expectContained(
      () => <InviteMember />,
      (host) => host.querySelector("[data-invite-form]") !== null,
      { compact: true },
    );
  } finally {
    globalThis.fetch = priorFetch;
  }
});
