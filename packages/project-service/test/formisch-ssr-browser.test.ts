/** Catalog SSR through the real host worker, project gateway and admitted browser runtime. */
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { ecosystemLibraryIdsFromBytes, libraryLinkPreloadsFromBytes } from "@karst/atlas";
import { libraryLinkClosureUrls } from "@karst/client-compiler/source-only";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { projectPublishedFileBytes, projectRevisionUiPlan } from "../src/publication-reader.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  submitSource,
  waitForServed,
} from "./helpers/program-lifecycle.js";

const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as typeof import("playwright");
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
}, 120_000);

const APP = `import "./App.css";
import { createSignal } from "solid-js";
import { createForm, Form, FormischField, v, TextField, TextFieldInput, TextFieldLabel,
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem, SelectLabel, FormDatePicker,
  DatePicker } from "karst/catalog";
export default function App() {
  const form = createForm({ schema: v.object({
    title: v.pipe(v.string(), v.nonEmpty("Title is required")),
    priority: v.picklist(["low", "medium", "high"], "Pick a priority"),
    due: v.optional(v.date())
  }) });
  const [output, setOutput] = createSignal("");
  const [calendar, setCalendar] = createSignal("");
  return <main><h1>Catalog SSR</h1><Form of={form} onSubmit={value => setOutput(JSON.stringify(value))}>
    <FormischField of={form} path={["title"]}>{field => <TextField value={field.input ?? ""}
      onChange={value => field.onInput(value)} validationState={field.errors ? "invalid" : "valid"}>
      <TextFieldLabel>Title</TextFieldLabel><TextFieldInput {...field.props} />
      <span role="alert">{field.errors?.[0]}</span></TextField>}</FormischField>
    <FormischField of={form} path={["priority"]}>{field => <Select options={["low", "medium", "high"]}
      value={field.input ?? null} onChange={value => field.onInput(value)} placeholder="Choose priority"
      itemComponent={props => <SelectItem item={props.item ?? null}>{props.item.rawValue}</SelectItem>}>
      <SelectLabel>Priority</SelectLabel><SelectTrigger aria-label="Priority">
        <SelectValue>{state => state.selectedOption()}</SelectValue></SelectTrigger><SelectContent />
      <span role="alert">{field.errors?.[0]}</span></Select>}</FormischField>
    <FormischField of={form} path={["due"]}>{field => <FormDatePicker field={field} label="Due" />}</FormischField>
    <button type="submit">Submit</button>
  </Form><output id="result">{output()}</output>
    <DatePicker label="Standalone date" onChange={day => setCalendar(day ?? "")} />
    <output id="calendar">{calendar()}</output></main>;
}`;

const COUNTER = `import { createSignal } from "solid-js";
import { useLocation } from "@solidjs/router";
export function Counter() {
  const [count, setCount] = createSignal(0);
  const location = useLocation();
  return <section><button id="island-counter" onClick={() => setCount(count() + 1)}>Count {count()}</button>
    <output id="island-path">{location.pathname}</output></section>;
}`;
const ISLAND_APP = `import "./App.css";
import { readableLabel } from "karst/catalog";
import { Counter } from "./Counter";
export default function App() { return <main><h1 id="server-label">{readableLabel("createdAt")}</h1><Counter /></main>; }`;

test("the installed catalog renders on the server, hydrates those nodes, validates and submits", async () => {
  // This proof adopts native SSR nodes; interpreted SSR remains deferred.
  const selected = await lifecycleFixture(
    {
      "src/app.tsx": APP,
      "src/Counter.tsx": COUNTER,
      "src/App.css": '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n',
    },
    { delivery: { ssr: true }, execution: { defaultExecutor: "esm" } },
    [],
    { builtCatalog: true },
  );
  const lane = await startRuntime(selected);
  await waitForServed(lane, 0);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const scope = window as unknown as {
      serverInput?: Element;
      serverTrigger?: Element;
      serverDateInput?: Element;
      serverCalendarInput?: Element;
    };
    new MutationObserver(() => {
      scope.serverInput ??= document.querySelector("input") ?? undefined;
      scope.serverTrigger ??= document.querySelector('button[aria-label="Priority"]') ?? undefined;
      scope.serverDateInput ??= document.querySelector('form [role="spinbutton"]') ?? undefined;
      scope.serverCalendarInput ??=
        document.querySelector('main > [role="group"] [role="spinbutton"]') ?? undefined;
    }).observe(document, { subtree: true, childList: true });
  });
  const response = await page.goto(lane.runtime.browserUrl);
  const html = await response!.text();
  expect(html).toContain("data-ssr-root");
  expect(html).toContain("Choose priority");
  expect(html).toContain('role="spinbutton"');
  expect(html.match(/<button[^>]*aria-label="Priority"[^>]*>/u)?.[0]).toContain('type="button"');
  await page.waitForFunction(
    () => document.querySelector("div[data-project-application]:not([inert])") !== null,
  );
  expect(await page.locator("output[data-project-diagnostic]").allTextContents()).toEqual([]);
  // Native Select combines its associated label and current value in the accessible name.
  const priorityTrigger = page.getByRole("button", { name: /^Priority\b.*Choose priority$/u });
  expect(await priorityTrigger.count()).toBe(1);
  expect(await priorityTrigger.getAttribute("type")).toBe("button");
  expect(
    await page.evaluate(() => {
      const scope = window as unknown as {
        serverInput?: Element;
        serverTrigger?: Element;
        serverDateInput?: Element;
        serverCalendarInput?: Element;
      };
      return [
        scope.serverInput === document.querySelector("input"),
        scope.serverTrigger === document.querySelector('button[aria-label="Priority"]'),
        scope.serverDateInput === document.querySelector('form [role="spinbutton"]'),
        scope.serverCalendarInput ===
          document.querySelector('main > [role="group"] [role="spinbutton"]'),
      ];
    }),
  ).toEqual([true, true, true, true]);
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect
    .poll(() => page.locator('[role="alert"]').allTextContents())
    .toContain("Title is required");
  expect(await page.getByLabel("Title", { exact: true }).count()).toBe(1);
  await page.getByLabel("Title", { exact: true }).fill("Apollo");
  await priorityTrigger.click();
  await page.getByRole("option", { name: "medium", exact: true }).click();
  expect(await page.getByRole("button", { name: /^Priority\b.*medium$/u }).count()).toBe(1);
  // Typed segments in Chrome's en-US order; each filled segment advances focus to the next.
  await page.locator('form [role="spinbutton"]').first().click();
  await page.keyboard.type("10162026");
  await page.getByRole("button", { name: "Submit", exact: true }).click();
  await expect
    .poll(async () => JSON.parse((await page.locator("#result").textContent()) || "null"))
    .toEqual({ title: "Apollo", priority: "medium", due: "2026-10-16T00:00:00.000Z" });
  await page.locator('main > [role="group"] [role="spinbutton"]').first().click();
  await page.keyboard.type("10172026");
  await expect.poll(() => page.locator("#calendar").textContent()).toBe("2026-10-17");
  await page.getByRole("button", { name: "Open Standalone date calendar", exact: true }).click();
  expect(
    await page
      .getByRole("button", { name: "Open Standalone date calendar", exact: true })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  await expect.poll(() => page.locator('[role="dialog"] [role="grid"]').isVisible()).toBe(true);
  expect(errors).toEqual([]);
  expect(await page.locator("output[data-project-diagnostic]").allTextContents()).toEqual([]);
  // The adapter's native head hints arrive in the shell's head markup; these links have no claim keys.
  expect(html.includes('rel="modulepreload"')).toBe(true);

  // Reuse the real accepted history and host. A new context makes absence of library requests
  // observable even though the form document above evaluated the catalog and date picker.
  await page.context().close();
  await submitSource(lane, "SSR catalog helper with Router island", { "src/app.tsx": ISLAND_APP });
  const successor = await waitForServed(lane, 1);
  const loaded = await lane.history.loadAcceptedRevision(successor);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
    throw new Error(JSON.stringify(loaded));
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const files = new Map(publication.material.files.map((file) => [file.servedPath, file]));
  const bytesAt = (url: string) => {
    const file = files.get(url);
    if (file === undefined) throw new Error(`publication omits ${url}`);
    return projectPublishedFileBytes(file);
  };
  const revision = JSON.parse(
    new TextDecoder().decode(bytesAt("/assets/client-revision.json")),
  ) as {
    library: { url: string; hash: string }[];
    uiPlanDataDigest: unknown;
  };
  expect(projectRevisionUiPlan(publication, revision.uiPlanDataDigest).entry.client).toBeNull();
  const selectedLink = revision.library[1]!;
  const selectedStaticRefs = libraryLinkPreloadsFromBytes(bytesAt(selectedLink.url));
  const fullLink = publication.receipt.compilerInputs.ecosystemModuleUrl!;
  expect(Object.keys(ecosystemLibraryIdsFromBytes(bytesAt(fullLink))).sort()).toEqual([
    "@solidjs/router",
    "karst/catalog",
    "karst/helm",
  ]);
  expect(Object.keys(ecosystemLibraryIdsFromBytes(bytesAt(selectedLink.url))).sort()).toEqual([
    "@solidjs/router",
    "karst/helm",
  ]);
  expect(selectedLink.url).not.toBe(fullLink);
  const eager = new Set(libraryLinkPreloadsFromBytes(bytesAt(fullLink)).map((ref) => ref.url));
  const deferred = [
    ...libraryLinkClosureUrls(bytesAt(fullLink), (url) =>
      url === revision.library[0]!.url ? undefined : bytesAt(url),
    ),
  ].filter((url) => !eager.has(url));
  expect(deferred.length).toBeGreaterThan(0);
  const islandPage = await browser.newPage();
  const requests: string[] = [],
    islandErrors: string[] = [];
  islandPage.on("request", (request) => {
    requests.push(new URL(request.url()).pathname);
  });
  islandPage.on("pageerror", (error) => islandErrors.push(error.message));
  await islandPage.addInitScript(() => {
    const scope = window as unknown as { serverLabel?: Element; serverCounter?: Element };
    new MutationObserver(() => {
      scope.serverLabel ??= document.querySelector("#server-label") ?? undefined;
      scope.serverCounter ??= document.querySelector("#island-counter") ?? undefined;
    }).observe(document, { subtree: true, childList: true });
  });
  const islandResponse = await islandPage.goto(lane.runtime.browserUrl);
  const islandHtml = await islandResponse!.text();
  expect(
    islandHtml
      .match(/<h1\b[^>]*id="server-label"[^>]*>(.*?)<\/h1>/su)?.[1]
      ?.replace(/<!--[\s\S]*?-->/gu, ""),
  ).toBe("Created at");
  expect(
    islandHtml
      .match(/<button\b[^>]*id="island-counter"[^>]*>(.*?)<\/button>/su)?.[1]
      ?.replace(/<!--[\s\S]*?-->/gu, ""),
  ).toBe("Count 0");
  await islandPage.waitForFunction(
    () => document.querySelector("div[data-project-application]:not([inert])") !== null,
  );
  await islandPage.locator("#island-counter").click();
  await expect.poll(() => islandPage.locator("#island-counter").textContent()).toBe("Count 1");
  expect(await islandPage.locator("#island-path").textContent()).toBe("/");
  expect(
    await islandPage.evaluate(() => {
      const scope = window as unknown as { serverLabel?: Element; serverCounter?: Element };
      return [
        scope.serverLabel === document.querySelector("#server-label"),
        scope.serverCounter === document.querySelector("#island-counter"),
      ];
    }),
  ).toEqual([true, true]);
  const hints = [...islandHtml.matchAll(/<link rel="modulepreload" href="([^"]+)">/gu)].map(
    (match) => match[1],
  );
  for (const ref of [...revision.library, ...selectedStaticRefs]) {
    expect(hints).toContain(ref.url);
    expect(requests).toContain(ref.url);
  }
  expect(deferred.some((url) => hints.includes(url))).toBe(false);
  expect(deferred.some((url) => requests.includes(url))).toBe(false);
  expect(requests).not.toContain(fullLink);
  expect(islandErrors).toEqual([]);
  expect(await islandPage.locator("output[data-project-diagnostic]").allTextContents()).toEqual([]);
}, 180_000);
