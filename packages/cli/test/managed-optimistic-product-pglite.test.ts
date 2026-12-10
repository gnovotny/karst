/**
 * Managed journeys on the checkout service and the default PGlite vehicle: the generated todo
 * app, the optimistic task list under SSR, and the users/tasks collection journey on a second
 * route, each in its own project. A shared project still fails (2026-09-24): one page mounting
 * both views left the optimistic create pending. Each case needs a fresh project because each
 * authors a different application and the optimistic and team cases restart their service.
 * All cases share one Chrome with a fresh context per page.
 */
import type { Browser, Page } from "playwright";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

import {
  closeResources,
  driveOptimisticJourney,
  type ManagedProject,
  openManagedProject,
  resources,
  verifyOptimisticAfterRestart,
} from "./helpers/managed-optimistic-product.js";
import {
  MANAGED_OPTIMISTIC_APP,
  MANAGED_OPTIMISTIC_OPERATIONS,
  MANAGED_OPTIMISTIC_SCHEMA,
  TEAM_APP,
  TEAM_OPERATIONS,
  TEAM_ROUTES_APP,
  TEAM_SCHEMA,
} from "./fixtures/managed-optimistic-product.js";

afterEach(closeResources, 120_000);

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

it(
  "settles generated todo actions, re-enables controls, and persists consecutive writes",
  {
    timeout: 900_000,
  },
  async () => {
    // The generated app uses createOptimistic for its saving flag. Query rows alone
    // can update while useAction's Promise remains pending, so assert the UI after await.
    const files = Object.fromEntries(
      await Promise.all(
        ["app.tsx", "operations.tsx", "schema.tsx"].map(async (name) => [
          `src/${name}`,
          await readFile(new URL(`./fixtures/generated-todo/${name}.txt`, import.meta.url), "utf8"),
        ]),
      ),
    );
    const managed = await openManagedProject(files);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    resources.push(() => context.close());
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(managed.running().browserUrl);
    const input = page.getByRole("textbox", { name: "New task", exact: true });
    const app = page.locator("[data-project-application]");
    const status = app.getByRole("status");
    const add = app.getByRole("button", { name: "Add task", exact: true });
    const row = (title: string) => app.locator("li").filter({ hasText: title });
    const settled = async (message: string) => {
      await expect
        .poll(
          async () => ({
            message: await status.innerText(),
            inputEnabled: await input.isEnabled(),
            addEnabled: await add.isEnabled(),
          }),
          { timeout: 30_000 },
        )
        .toEqual({ message, inputEnabled: true, addEnabled: true });
    };
    await input.waitFor({ timeout: 30_000 });
    for (const title of ["First task", "Second task"]) {
      await input.fill(title);
      await add.click();
      await settled("Task added.");
      expect(await input.inputValue()).toBe("");
      await row(title).waitFor();
      expect(
        await row(title).getByRole("button", { name: "Complete", exact: true }).isEnabled(),
      ).toBe(true);
      expect(
        await row(title)
          .getByRole("button", { name: `Remove ${title}`, exact: true })
          .isEnabled(),
      ).toBe(true);
    }
    await row("First task").getByRole("button", { name: "Complete", exact: true }).click();
    await settled("Task completed.");
    await row("First task").getByRole("button", { name: "Done", exact: true }).waitFor();
    await row("Second task")
      .getByRole("button", { name: "Remove Second task", exact: true })
      .click();
    await settled("Task removed.");
    await expect.poll(() => row("Second task").count()).toBe(0);
    await page.reload();
    await row("First task")
      .getByRole("button", { name: "Done", exact: true })
      .waitFor({ timeout: 30_000 });
    expect(await row("Second task").count()).toBe(0);
    expect(await input.isEnabled()).toBe(true);
    await row("First task").getByRole("button", { name: "Remove First task", exact: true }).click();
    await settled("Task removed.");
    await expect.poll(() => app.locator("li").count()).toBe(0);
    expect(errors).toEqual([]);
  },
);

type TeamProjection = Readonly<{
  users: readonly Readonly<{
    id: string;
    name: string;
    tasks: readonly Readonly<{ id: string; title: string; status: string }>[];
  }>[];
  tasks: readonly Readonly<{
    id: string;
    title: string;
    status: string;
    ownerId: string;
    owner: { id: string; name: string };
  }>[];
  counts: readonly Readonly<{ ownerId: string; total: number }>[];
}>;

async function teamProjection(page: Page): Promise<TeamProjection> {
  return JSON.parse(await page.locator("#team-projection").innerText()) as TeamProjection;
}

async function waitTeam(
  page: Page,
  predicate: (value: TeamProjection) => boolean,
): Promise<TeamProjection> {
  const deadline = Date.now() + 30_000;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await teamProjection(page);
      last = value;
      if (predicate(value)) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const status = await page
    .locator("#team-status")
    .innerText()
    .catch(() => "unavailable");
  throw new Error(
    `users/tasks did not settle: status=${status} last=${
      last instanceof Error ? String(last) : JSON.stringify(last)
    }`,
  );
}

type TeamIds = Readonly<{ adaId: string; graceId: string }>;

/**
 * Two clients of the users/tasks view at `url`: nested reads, grouped counts, and CRUD. With
 * `navigate`, each page loads `url` and then follows the `#to-team` link.
 */
async function driveTeamJourney(
  browser: Browser,
  managed: ManagedProject,
  url: string,
  navigate = false,
): Promise<TeamIds> {
  const leftContext = await browser.newContext();
  const rightContext = await browser.newContext();
  resources.push(async () => {
    await Promise.all([leftContext.close(), rightContext.close()]);
  });
  const left = await leftContext.newPage();
  const right = await rightContext.newPage();
  const errors: string[] = [];
  for (const page of [left, right]) {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
  }
  await Promise.all(
    [left, right].map(async (page) => {
      await page.goto(url);
      if (navigate) await page.locator("#to-team").click();
    }),
  );
  try {
    await Promise.all(
      [left, right].map((page) => page.locator("#team-ready").waitFor({ timeout: 30_000 })),
    );
  } catch {
    throw new Error(
      `users/tasks browser failed: ${JSON.stringify({
        errors,
        html: (await left.content()).slice(-4000),
        status: await managed.describe(),
      })}`,
    );
  }
  expect(await left.locator("#team-ready").innerText()).toBe("ready");
  expect(
    await waitTeam(left, (value) => value.users.length === 0 && value.tasks.length === 0),
  ).toMatchObject({ counts: [] });

  await left.locator("#name").fill("Ada");
  await left.locator("#add-user").click();
  const first = await waitTeam(
    left,
    (value) => value.users.length === 1 && value.users[0]?.name === "Ada",
  );
  const adaId = first.users[0]!.id;
  expect(adaId).toMatch(/^[0-9a-f-]{36}$/u);
  expect((await waitTeam(right, (value) => value.users[0]?.id === adaId)).users[0]?.tasks).toEqual(
    [],
  );

  await left.locator("#team-title").fill("Review");
  await left.locator("#add-task").click();
  const added = await waitTeam(
    left,
    (value) =>
      value.users[0]?.tasks[0]?.title === "Review" &&
      value.tasks[0]?.owner?.name === "Ada" &&
      value.counts[0]?.total === 1,
  );
  const taskId = added.tasks[0]!.id;
  expect(added.tasks[0]?.ownerId).toBe(adaId);
  expect(added.users[0]?.tasks[0]?.id).toBe(taskId);
  expect(added.counts[0]?.ownerId).toBe(adaId);
  expect(
    (
      await waitTeam(
        right,
        (value) =>
          value.tasks[0]?.id === taskId &&
          value.users[0]?.tasks[0]?.id === taskId &&
          value.counts[0]?.total === 1,
      )
    ).tasks[0]?.owner.name,
  ).toBe("Ada");

  await left.locator("#finish-task").click();
  await waitTeam(
    left,
    (value) => value.tasks[0]?.status === "done" && value.users[0]?.tasks[0]?.status === "done",
  );
  await waitTeam(right, (value) => value.tasks[0]?.status === "done");

  await left.locator("#name").fill("Grace");
  await left.locator("#add-user").click();
  const twoUsers = await waitTeam(
    left,
    (value) => value.users.length === 2 && value.users[1]?.name === "Grace",
  );
  const graceId = twoUsers.users[1]!.id;
  await left.locator("#move-task").click();
  const moved = await waitTeam(
    left,
    (value) =>
      value.tasks[0]?.ownerId === graceId &&
      value.users[0]?.tasks.length === 0 &&
      value.users[1]?.tasks[0]?.id === taskId &&
      value.counts[0]?.ownerId === graceId,
  );
  expect(moved.tasks[0]?.owner.name).toBe("Grace");
  await waitTeam(
    right,
    (value) => value.tasks[0]?.ownerId === graceId && value.users[1]?.tasks[0]?.id === taskId,
  );

  await left.locator("#delete-task").click();
  await waitTeam(
    left,
    (value) =>
      value.tasks.length === 0 &&
      value.counts.length === 0 &&
      value.users.every((user) => user.tasks.length === 0),
  );
  await waitTeam(
    right,
    (value) =>
      value.tasks.length === 0 &&
      value.counts.length === 0 &&
      value.users.length === 2 &&
      value.users.every((user) => user.tasks.length === 0),
  );
  await Promise.all([leftContext.close(), rightContext.close()]);
  expect(errors).toEqual([]);
  return { adaId, graceId };
}

/** After a restart, a fresh browser reads exactly the users created before it and no tasks. */
async function verifyTeamAfterRestart(
  browser: Browser,
  url: string,
  ids: TeamIds,
  names: readonly string[],
): Promise<void> {
  const context = await browser.newContext();
  const fresh = await context.newPage();
  const errors: string[] = [];
  fresh.on("pageerror", (error) => errors.push(error.message));
  await fresh.goto(url);
  await fresh.locator("#team-ready").waitFor();
  const recovered = await waitTeam(
    fresh,
    (value) =>
      value.users.length === names.length &&
      value.users[0]?.id === ids.adaId &&
      value.users[1]?.id === ids.graceId &&
      value.tasks.length === 0 &&
      value.counts.length === 0,
  );
  expect(recovered.users.map((user) => user.name)).toEqual(names);
  expect(errors).toEqual([]);
  await context.close();
}

it(
  "admits the authored task-list and count, then pairs browser prediction with real writes (ssr=true)",
  {
    timeout: 900_000,
  },
  async () => {
    // Native SSR adoption is the subject; interpreted SSR remains deferred.
    const managed = await openManagedProject(
      {
        "src/app.tsx": MANAGED_OPTIMISTIC_APP,
        "src/schema.tsx": MANAGED_OPTIMISTIC_SCHEMA,
        "src/operations.tsx": MANAGED_OPTIMISTIC_OPERATIONS,
      },
      { ssr: true, defaultExecutor: "esm" },
    );
    const lost = await driveOptimisticJourney(browser, managed);
    const running = await managed.restart();
    const freshContext = await browser.newContext();
    resources.push(() => freshContext.close());
    await verifyOptimisticAfterRestart(await freshContext.newPage(), running, lost);
  },
);

/** Adds a user from `page` and waits until the projection shows it. */
async function addTeamUser(page: Page, name: string): Promise<void> {
  await page.locator("#team-ready").waitFor({ timeout: 30_000 });
  await page.locator("#name").fill(name);
  await page.locator("#add-user").click();
  await waitTeam(page, (value) => value.users.some((user) => user.name === name));
}

it(
  "serves nested reads, grouped counts and two-client CRUD on a second route, after it moves, and after restart",
  {
    timeout: 900_000,
  },
  async () => {
    // BUG-020: the second route's actions were refused (KST_LIVE_QUERY_ATTACHMENT_REFUSED, shown as KST_SERVER_TRANSPORT_UNAVAILABLE), a direct load
    // was a 404, and after a successor moved the view to "/" the open page refused its first action.
    const managed = await openManagedProject({
      "src/app.tsx": TEAM_ROUTES_APP,
      "src/team-schema.tsx": TEAM_SCHEMA,
      "src/team-operations.tsx": TEAM_OPERATIONS,
    });
    const base = managed.running().browserUrl.replace(/\/$/u, "");
    const ids = await driveTeamJourney(browser, managed, `${base}/`, true);

    const context = await browser.newContext();
    resources.push(() => context.close());
    // Each document needs its own connection pool while the first client's query streams remain open.
    const openContext = await browser.newContext();
    resources.push(() => openContext.close());
    const errors: string[] = [];
    const direct = await context.newPage();
    const open = await openContext.newPage();
    for (const page of [direct, open]) {
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("response", (response) => {
        if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
      });
    }
    expect((await direct.goto(`${base}/team`))?.status()).toBe(200);
    await addTeamUser(direct, "Linus");

    await open.goto(`${base}/`);
    await open.locator("#to-team").waitFor();
    await managed.update({ "src/app.tsx": TEAM_APP });
    await addTeamUser(open, "Moved");
    expect(new URL(open.url()).pathname).toBe("/");
    expect(errors).toEqual([]);
    await Promise.all([context.close(), openContext.close()]);

    // The moved view serves at "/" after restart with every committed user and no tasks.
    const restarted = await managed.restart();
    await verifyTeamAfterRestart(browser, restarted.browserUrl, ids, [
      "Ada",
      "Grace",
      "Linus",
      "Moved",
    ]);
  },
);
