/** Native application and interpreted program forms through the real project runtime. */
import { appendFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, afterEach, expect, test } from "vitest";
import type { Page } from "playwright";
import {
  ecosystemLibraryIdsFromBytes,
  libraryBindingFromBytes,
  libraryLinkPreloadsFromBytes,
} from "@karst/atlas";
import {
  installTestDependencies,
  TEST_INSTALLED_RUNTIME_AUTHORITY,
  TEST_KARST_SOLID_PEER_EDGES,
} from "./project-dependencies-fixture.js";
import { diskFileStore } from "@karst/dependencies/files-node";
import { projectLibraryPartitionV1 } from "../src/library-partition-store.js";
import { readProjectDependencies } from "../src/project-dependencies.js";
import { loadFrozenProjectRuntimeInputs } from "../src/publication-frozen.js";
import { inputFormDefinitionV1 } from "../../nf-transform/src/template/input-form";
import {
  cleanupLifecycle,
  eligibleAt,
  lifecycleFixture,
  saved,
  startRuntime,
  stop,
  submitSource,
  waitForServed,
} from "./helpers/program-lifecycle.js";

const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as typeof import("playwright");
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
afterEach(async () => {
  await cleanupLifecycle();
}, 120_000);
afterAll(async () => {
  await browser?.close();
}, 120_000);
async function chrome() {
  return (browser ??= await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--no-sandbox"],
  }));
}

const GAP_TYPE =
  '{ note: string | null; tags: ("a" | "b" | "c")[]; start: Date; nullable: Date | null; optional?: Date; day: Date }';
const GAP_MAPPING = inputFormDefinitionV1(GAP_TYPE, {
  multiline: ["note"],
  dateTime: ["start", "nullable", "optional"],
});
if (!GAP_MAPPING.ok) throw new Error(GAP_MAPPING.reason);
const GAP_FORM = `
function GapForm() {
  const [answer, setAnswer] = createSignal("");
  const definition = ${JSON.stringify(GAP_MAPPING.definition)} as const;
  return <section data-gap-form><InputForm definition={definition}
    submit={async value => { setAnswer(JSON.stringify(value)); return { ok: true }; }} cancel={() => {}} />
    <output>{answer()}</output></section>;
}
`;
const FORM = `import { createSignal, For } from "solid-js";
import { createForm, Form, FormischField, FieldArray, insert, InputForm, v } from "karst/catalog";

export function AnswerForm() {
  const form = createForm({ schema: v.object({
    amount: v.number(), owner: v.object({ name: v.pipe(v.string(), v.nonEmpty("Name is required")) }),
    items: v.array(v.pipe(v.string(), v.nonEmpty("Item is required")))
  }), initialInput: { items: [""] } });
  const [output, setOutput] = createSignal("");
  return <section><section data-core-form><Form of={form} onSubmit={value => setOutput(JSON.stringify(value))}>
    <FormischField of={form} path={["amount"]}>{field => <label>Amount<input {...field.props} type="number"
      value={field.input ?? ""} onInput={event => field.onInput(event.currentTarget.valueAsNumber)} />
      <span role="alert">{field.errors?.[0]}</span></label>}</FormischField>
    <FormischField of={form} path={["owner", "name"]}>{field => <label>Name<input {...field.props}
      value={field.input ?? ""} /><span role="alert">{field.errors?.[0]}</span></label>}</FormischField>
    <FieldArray of={form} path={["items"]}>{array => <div><For each={array.items}>{(_, index) =>
      <FormischField of={form} path={["items", index()]}>{field => <label>Item<input {...field.props}
        value={field.input ?? ""} /><span role="alert">{field.errors?.[0]}</span></label>}</FormischField>
    }</For></div>}</FieldArray>
    <button type="button" onClick={() => insert(form, { path: ["items"], initialInput: "" })}>Add item</button>
    <button type="submit">Submit</button><button type="button" onClick={() => setOutput("cancelled")}>Cancel</button>
  </Form><output>{output()}</output></section><GapForm /></section>;
}
${GAP_FORM}
`;
const APP = `import "./App.css";
import { createSignal, Show } from "solid-js";
import { AnswerForm } from "./AnswerForm";
import { Program } from "karst/programs";
export default function App() {
  return <main><h1>Forms</h1><div id="native"><AnswerForm /></div>
    <div id="program"><Program id="answer" /></div></main>;
}
`;

test("native and relaxed program stores validate nested fields and arrays and submit typed values", async () => {
  const selected = await lifecycleFixture(
    {
      "src/app.tsx": APP,
      "src/AnswerForm.tsx": FORM,
      "src/App.css": '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n',
    },
    {},
    [],
    { programs: true, builtCatalog: true },
  );
  const lane = await startRuntime(selected);
  const selector = await waitForServed(lane, 0);
  const programForm = FORM.replace(
    "export function AnswerForm",
    "export default function AnswerForm",
  );
  const program = await saved(lane, "answer", [
    { path: "karst-programs/answer/Main.tsx", source: programForm },
  ]);
  await eligibleAt(lane, "answer", selector, program.revision.revisionId);
  const strict = await lane.programs.create({
    programId: "strict-answer",
    programProfile: "strict",
    files: [{ path: "karst-programs/strict-answer/Main.tsx", source: programForm }],
  });
  expect(strict.kind).toBe("refused");
  if (strict.kind !== "refused") throw new Error("strict form unexpectedly admitted");
  expect(
    strict.diagnostics.some(
      (row) => row.code === "KST_EXECUTION_PROFILE_UNSUPPORTED" && row.repair !== undefined,
    ),
  ).toBe(true);
  const page = await (await chrome()).newPage({ timezoneId: "America/New_York" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(lane.runtime.browserUrl);
  for (const id of ["native", "program"]) {
    const scope = page.locator(`#${id} [data-core-form]`);
    await scope.getByRole("button", { name: "Submit", exact: true }).click();
    await expect
      .poll(() => scope.locator('[role="alert"]').allTextContents())
      .toContain("Name is required");
    await scope.getByLabel("Amount", { exact: false }).fill("42");
    await scope.getByLabel("Name", { exact: false }).fill("Ada");
    await scope.getByLabel("Item", { exact: false }).fill("first");
    await scope.getByRole("button", { name: "Add item", exact: true }).click();
    await scope.getByLabel("Item", { exact: false }).nth(1).fill("second");
    await scope.getByRole("button", { name: "Submit", exact: true }).click();
    await expect
      .poll(async () => JSON.parse((await scope.locator("output").textContent()) || "null"))
      .toEqual({ amount: 42, owner: { name: "Ada" }, items: ["first", "second"] });
  }
  expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(
    "America/New_York",
  );
  for (const id of ["native", "program"]) {
    const scope = page.locator(`#${id} [data-gap-form]`);
    await scope.getByText("c", { exact: true }).click();
    await expect
      .poll(() => scope.getByLabel("c", { exact: true }).isChecked(), {
        message: `${id}: c selection`,
      })
      .toBe(true);
    await scope.getByText("a", { exact: true }).click();
    await expect
      .poll(() => scope.getByLabel("a", { exact: true }).isChecked(), {
        message: `${id}: a selection`,
      })
      .toBe(true);
    expect(
      await scope.getByLabel("c", { exact: true }).isChecked(),
      `${id}: c retained after a`,
    ).toBe(true);
    const selectedDays: Record<string, string> = {};
    for (const field of ["start", "nullable", "optional", "day"]) {
      await scope.getByRole("button", { name: `Open ${field} calendar`, exact: true }).click();
      const date = page
        .locator(
          '[role="dialog"] [role="gridcell"] > [role="button"]:not([data-disabled]):not([data-outside-month])',
        )
        .first();
      selectedDays[field] = (await date.getAttribute("data-value")) ?? "";
      await date.click();
      await expect
        .poll(() => page.locator('[role="dialog"]').count(), {
          message: `${field}: calendar closes`,
        })
        .toBe(0);
    }
    await scope.getByRole("button", { name: "Submit", exact: true }).click();
    await expect.poll(() => scope.locator('[role="alert"]').count()).toBe(3);
    expect(await scope.locator("output").textContent()).toBe("");
    for (const field of ["start", "nullable", "optional"])
      await scope.getByLabel(`${field} time`, { exact: true }).fill("14:30");
    await scope.getByRole("button", { name: "Submit", exact: true }).click();
    const expectedDates = await page.evaluate(
      (days) =>
        Object.fromEntries(
          Object.entries(days).map(([field, day]) => [
            field,
            new Date(`${day}T14:30:00`).toISOString(),
          ]),
        ),
      selectedDays,
    );
    expect(expectedDates.start).not.toContain("T14:30");
    expectedDates.day = `${selectedDays.day}T00:00:00.000Z`;
    await expect
      .poll(async () => JSON.parse((await scope.locator("output").textContent()) || "null"))
      .toEqual({ note: null, tags: ["a", "c"], ...expectedDates });
    expect(await scope.locator("textarea").count()).toBe(1);
    for (const field of ["start", "nullable", "optional"]) {
      expect(await scope.getByLabel(`${field} time`, { exact: true }).inputValue()).toBe("14:30");
      expect(await scope.locator(`input[name='${JSON.stringify([field])}']`).inputValue()).toBe(
        selectedDays[field],
      );
    }
  }
  expect(errors).toEqual([]);
  await page.close();
}, 180_000);

const LIBRARY_APP = (catalog: boolean, programId: string, program = true) => `import "./App.css";
import { createSignal, Show } from "solid-js";
import { useLocation } from "@solidjs/router";
${catalog ? 'import { Button } from "karst/catalog"; export const nativeButton = Button;' : ""}
${program ? 'import { Program } from "karst/programs";' : ""}
export default function App() {
  const [count, setCount] = createSignal(0);
  const [mounted, setMounted] = createSignal(false);
  const location = useLocation();
  return <main><h1>${catalog ? "Button app" : program ? "Independent program catalog" : "Router only"}</h1><output id="router-path">{location.pathname}</output>
    <${catalog ? "Button" : "button"} onClick={() => setCount(count() + 1)}>Native increment</${catalog ? "Button" : "button"}>
    <output id="native-count">{count()}</output>
    <button onClick={() => setMounted(true)}>Mount program</button>
    <section id="library-program">${program ? `<Show when={mounted()}><Program id="${programId}" /></Show>` : ""}</section>
  </main>;
}`;
const LIBRARY_PROGRAM = (compareNative: boolean) => `import { createSignal, Show } from "solid-js";
import { Button, DatePicker } from "karst/catalog";
${compareNative ? 'import { nativeButton } from "../../src/app";' : ""}
export default function Main() {
  const [shown, setShown] = createSignal(false);
  const [count, setCount] = createSignal(0);
  const [date, setDate] = createSignal("");
  return <section>
    ${compareNative ? '<output id="catalog-identity">{nativeButton === Button ? "shared" : "duplicated"}</output>' : ""}
    <Button onClick={() => setCount(count() + 1)}>Program increment</Button><output id="program-count">{count()}</output>
    <Button onClick={() => setShown(true)}>Show program date</Button>
    <Show when={shown()}><DatePicker label="Program date" onChange={day => setDate(day ?? "")} /></Show>
    <output id="program-date-result">{date()}</output>
  </section>;
}`;

function observeLibraries(page: Page) {
  const requests: string[] = [],
    errors: string[] = [];
  const links: Promise<readonly string[] | null>[] = [];
  let documents = 0;
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/m/")) requests.push(path);
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith("/m/") && response.ok())
      links.push(
        response
          .body()
          .then((bytes) =>
            libraryBindingFromBytes(bytes) === undefined
              ? null
              : Object.keys(ecosystemLibraryIdsFromBytes(bytes)).sort(),
          ),
      );
  });
  return { requests, errors, links, documents: () => documents };
}

async function useProgramDate(page: Page) {
  await page.getByRole("button", { name: "Show program date", exact: true }).click();
  // Typed segments in Chrome's en-US order; each filled segment advances focus to the next.
  await page.locator('#library-program [role="spinbutton"]').first().click();
  await page.keyboard.type("10172026");
  await expect.poll(() => page.locator("#program-date-result").textContent()).toBe("2026-10-17");
  await page.getByRole("button", { name: "Open Program date calendar", exact: true }).click();
  await expect.poll(() => page.locator('[role="dialog"] [role="grid"]').isVisible()).toBe(true);
}

test("Program DatePicker loads on render, shares the app catalog, and requalifies its retained closure at the first mount after an installed change", async () => {
  // The form journey above renders native date fields at boot. This fresh runtime isolates
  // program-only loading; Button sharing, a source edit and restart reuse its store.
  const selected = await lifecycleFixture(
    {
      "src/app.tsx": LIBRARY_APP(false, "independent-date", false),
      "src/App.css": '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n',
    },
    {},
    ["@solidjs/router"],
    { programs: true, builtCatalog: true },
  );
  const lane = await startRuntime(selected);
  const initial = await waitForServed(lane, 0);
  const independent = await saved(lane, "independent-date", [
    { path: "karst-programs/independent-date/Main.tsx", source: LIBRARY_PROGRAM(false) },
  ]);
  await eligibleAt(lane, "independent-date", initial, independent.revision.revisionId);
  const libraries = independent.revision.material.clientLibraries!;
  const catalog = libraries.refs.roots.find((root) => root.specifier === "karst/catalog")!;
  const linkIndex = libraries.refs.modules.findIndex(
    (module) => module.url === libraries.refs.link.url,
  );
  const eager = new Set([
    libraries.refs.link.url,
    ...libraryLinkPreloadsFromBytes(new TextEncoder().encode(libraries.sources[linkIndex]!)).map(
      (ref) => ref.url,
    ),
  ]);
  const lazy = libraries.refs.modules
    .filter((module) => !eager.has(module.url))
    .map((module) => module.url);
  expect(lazy.length).toBeGreaterThan(0);
  // Program refs retain exact bytes but omit the source-owned lazy asset names. Derive the
  // existing partition once for those names, and require the exact retained partition identity.
  const { library } = await loadFrozenProjectRuntimeInputs(TEST_INSTALLED_RUNTIME_AUTHORITY);
  const files = diskFileStore();
  const { partition } = await projectLibraryPartitionV1(
    await readProjectDependencies({ files, root: selected.project.root, release: null }),
    files,
    library,
    undefined,
  );
  expect(partition.identity).toBe(libraries.refs.binding.partition);
  const dateAssets = new Set(partition.assets["karst/catalog/date-picker"]!);
  const chartAssets = partition.assets["karst/catalog/charts"]!;
  expect(dateAssets.size).toBeGreaterThan(0);
  expect(chartAssets.length).toBeGreaterThan(0);
  const chartOnly = chartAssets.filter((url) => !eager.has(url) && !dateAssets.has(url));
  expect(chartOnly).toContain(chartAssets[0]);

  // Application source imports no catalog. The mandatory generated Helm root may already
  // share its core, so this proves program's own link/closure and deferred render, not a cold
  // catalog core or an independent component-CSS delivery proof.
  const fresh = await (await chrome()).newContext();
  const freshPage = await fresh.newPage();
  const freshSeen = observeLibraries(freshPage);
  await freshPage.goto(lane.runtime.browserUrl);
  for (let index = 0; index < 3; index++)
    await freshPage.getByRole("button", { name: "Native increment", exact: true }).click();
  // Production always generates the Helm root. This is a Router-only
  // authored app, not the separate no-Helm compiler/browser qualification.
  expect((await Promise.all(freshSeen.links)).filter((link) => link !== null)).toEqual([
    ["@solidjs/router", "karst/helm"],
  ]);
  expect(freshSeen.requests.some((path) => lazy.includes(path))).toBe(false);
  await submitSource(lane, "first program mount import", {
    "src/app.tsx": LIBRARY_APP(false, "independent-date"),
  });
  const programSelector = await waitForServed(lane, 1);
  await expect
    .poll(() => freshPage.locator("h1").textContent(), { timeout: 30_000 })
    .toBe("Independent program catalog");
  expect(await freshPage.locator("#native-count").textContent()).toBe("3");
  expect(freshSeen.documents()).toBe(1);
  expect(freshSeen.requests.some((path) => lazy.includes(path))).toBe(false);
  await freshPage.getByRole("button", { name: "Mount program", exact: true }).click();
  await freshPage.getByRole("button", { name: "Program increment", exact: true }).click();
  expect(freshSeen.requests).toContain(catalog.url);
  expect(freshSeen.requests).toContain(libraries.refs.link.url);
  expect(freshSeen.requests.some((path) => lazy.includes(path))).toBe(false);
  const beforeIndependentDate = new Set(freshSeen.requests),
    independentDateOffset = freshSeen.requests.length;
  await useProgramDate(freshPage);
  const independentDateModules = freshSeen.requests.slice(independentDateOffset);
  expect(independentDateModules.length).toBeGreaterThan(0);
  expect(
    independentDateModules.every(
      (path) => dateAssets.has(path) && !beforeIndependentDate.has(path),
    ),
  ).toBe(true);
  expect(freshSeen.requests.filter((path) => chartOnly.includes(path))).toEqual([]);
  // The date control (segments plus calendar trigger) keeps the catalog's 32px control height
  // (min-h-8 since the UI redesign's field look).
  expect(
    await freshPage
      .getByRole("button", { name: "Open Program date calendar", exact: true })
      .locator("..")
      .evaluate((element) => getComputedStyle(element).height),
  ).toBe("32px");
  expect(await freshPage.locator("#native-count").textContent()).toBe("3");
  expect(freshSeen.documents()).toBe(1);
  expect(freshSeen.errors).toEqual([]);
  expect(await freshPage.locator("output[data-project-diagnostic]").allTextContents()).toEqual([]);
  expect(lane.history.accepted()).toMatchObject(programSelector);
  await fresh.close();

  await submitSource(lane, "native Button shares program catalog", {
    "src/app.tsx": LIBRARY_APP(true, "shared-date"),
  });
  const sharedSelector = await waitForServed(lane, 2);
  const shared = await saved(lane, "shared-date", [
    { path: "karst-programs/shared-date/Main.tsx", source: LIBRARY_PROGRAM(true) },
  ]);
  await eligibleAt(lane, "shared-date", sharedSelector, shared.revision.revisionId);
  const context = await (await chrome()).newContext();
  const page = await context.newPage();
  const seen = observeLibraries(page);
  await page.goto(lane.runtime.browserUrl);
  for (let index = 0; index < 3; index++)
    await page.getByRole("button", { name: "Native increment", exact: true }).click();
  await expect.poll(() => page.locator("#native-count").textContent()).toBe("3");
  await page.evaluate(() => {
    Object.assign(window, {
      libraryDocument: document,
      libraryCounter: document.querySelector("#native-count"),
    });
  });
  expect(seen.requests.some((path) => lazy.includes(path))).toBe(false);
  await page.getByRole("button", { name: "Mount program", exact: true }).click();
  await expect
    .poll(() => page.locator("#catalog-identity").textContent(), { timeout: 30_000 })
    .toBe("shared");
  await page.getByRole("button", { name: "Program increment", exact: true }).click();
  expect(await page.locator("#program-count").textContent()).toBe("1");
  expect(seen.requests.some((path) => lazy.includes(path))).toBe(false);
  const beforeSharedDate = new Set(seen.requests),
    sharedDateOffset = seen.requests.length;
  await useProgramDate(page);
  const sharedDateModules = seen.requests.slice(sharedDateOffset);
  expect(sharedDateModules.length).toBeGreaterThan(0);
  expect(
    sharedDateModules.every((path) => dateAssets.has(path) && !beforeSharedDate.has(path)),
  ).toBe(true);
  // Shared dependencies may load with the picker; the chart namespace and chart-only closure stay lazy.
  expect(seen.requests.filter((path) => chartOnly.includes(path))).toEqual([]);
  expect(await page.locator("#native-count").textContent()).toBe("3");
  expect(await page.locator("#program-count").textContent()).toBe("1");
  expect(
    await page.evaluate(() => {
      const held = window as unknown as { libraryDocument: Document; libraryCounter: Element };
      return (
        held.libraryDocument === document &&
        held.libraryCounter === document.querySelector("#native-count")
      );
    }),
  ).toBe(true);
  expect(seen.documents()).toBe(1);
  expect(seen.errors).toEqual([]);
  expect(lane.history.accepted()).toMatchObject(sharedSelector);
  await context.close();

  // A new installed catalog input creates partition B. Restart requalifies nothing; the first
  // mount on a B document re-admits the unchanged source, writes a qualified successor bound to
  // B and mounts it, without a document reload.
  await stop();
  await appendFile(
    join(selected.project.root, "node_modules/karst/dist/catalog/index.js"),
    "\n// stable-library-restart-B\n",
  );
  const installedB = await installTestDependencies(
    selected.project.root,
    TEST_KARST_SOLID_PEER_EDGES,
  );
  const restarted = await startRuntime({ ...selected, installed: installedB });
  const restartedSelector = await waitForServed(restarted, 3);
  expect((await restarted.programs.history("shared-date"))!.map((row) => row.revisionId)).toEqual([
    shared.revision.revisionId,
  ]);
  const stale = await (await chrome()).newContext();
  const stalePage = await stale.newPage();
  const staleSeen = observeLibraries(stalePage);
  await stalePage.goto(restarted.runtime.browserUrl);
  await stalePage.getByRole("button", { name: "Native increment", exact: true }).click();
  await stalePage.getByRole("button", { name: "Mount program", exact: true }).click();
  await expect
    .poll(() => stalePage.locator("#catalog-identity").textContent(), { timeout: 30_000 })
    .toBe("shared");
  await stalePage.getByRole("button", { name: "Program increment", exact: true }).click();
  expect(await stalePage.locator("#program-count").textContent()).toBe("1");
  await useProgramDate(stalePage);
  await stalePage.getByRole("button", { name: "Native increment", exact: true }).click();
  expect(await stalePage.locator("#native-count").textContent()).toBe("2");
  expect(staleSeen.documents()).toBe(1);
  expect(staleSeen.errors).toEqual([]);
  const successor = (await restarted.programs.open("shared-date"))!.head;
  expect(successor).toMatchObject({
    baseRevisionId: shared.revision.revisionId,
    admittedAgainst: restartedSelector,
    material: { modules: shared.revision.material.modules },
  });
  expect(successor.revisionId).not.toBe(shared.revision.revisionId);
  expect(successor.material.clientLibraries!.refs.binding.partition).not.toBe(
    libraries.refs.binding.partition,
  );
  await stale.close();

  // An application edit removing the export the program imports: the next mount's re-admission
  // fails, so the program suspends with that failure and the mount is refused.
  await submitSource(restarted, "remove nativeButton", {
    "src/app.tsx": LIBRARY_APP(false, "shared-date"),
  });
  await waitForServed(restarted, 4);
  const removed = await (await chrome()).newContext();
  const removedPage = await removed.newPage();
  const removedSeen = observeLibraries(removedPage);
  await removedPage.goto(restarted.runtime.browserUrl);
  await removedPage.getByRole("button", { name: "Mount program", exact: true }).click();
  await expect
    .poll(
      () =>
        removedPage
          .locator("#library-program [data-program-stopped]")
          .getAttribute("data-program-stopped"),
      { timeout: 30_000 },
    )
    .toContain("KST_PROGRAM_SUSPENDED");
  expect(
    await removedPage
      .locator("#library-program [data-program-stopped]")
      .getAttribute("data-program-stopped"),
  ).toContain("KST_UNRESOLVED_IMPORT");
  await removedPage.getByRole("button", { name: "Native increment", exact: true }).click();
  expect(await removedPage.locator("#native-count").textContent()).toBe("1");
  expect(removedSeen.documents()).toBe(1);
  expect(removedSeen.errors).toEqual([]);
  expect(await restarted.programs.suspensionFor("shared-date")).toMatchObject({
    revisionId: successor.revisionId,
  });
  await removed.close();
}, 300_000);
