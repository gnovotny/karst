/**
 * T5's Cloudflare proof app and its requests (plan `cloudflare-build-target` T5): the export
 * install proof builds it with Vite and the tab build under `wrangler dev --local`, and the
 * browser runtime's Deploy journey deploys it from Helm (plan `cloudflare-deploy-from-helm` C7).
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

const REPO = fileURLToPath(new URL("../../../..", import.meta.url));

/**
 * The Cloudflare proof's sources over the empty starter, its pages under `routes`: a unique field,
 * a page that lists and adds rows through server functions and renders a catalog component and a
 * chat, and an HTTP route. The route's `step` reads after its write (refused under save-at-end), or
 * holds its unsaved write until a later request releases it, so another request can save the same
 * title first. A route group's layout and a nested layout hold a dynamic and a catch-all page,
 * which renders a Lucide icon, a relative image and Tailwind classes, reads a query the component
 * declares and calls an inline and a nested server function; another page shows `import.meta.env` on the client and the Worker.
 * Two flight pages each list the rows and add one through the catalog's ConfirmedAction, whose
 * write runs inside a core action, so the client asks for single flight; only the preloaded one
 * declares a route `preload`. With `browserPage` the plain one reads `window` when its module loads,
 * as a client-mode page written for the browser may, which no server import of it survives.
 */
export const cloudflareSources = (
  routes: string,
  browserPage = false,
): Readonly<Record<string, string>> => ({
  "src/schema.ts": `import { collection } from "karst/db";

export const Notes = collection("note", {
  title: { type: "text", required: true, unique: true },
});
`,
  "src/notes.ts": `import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";

export const listNotes = GET(async () => {
  "use server";
  return (await find({ collection: "note" })).map((row) => row.title).sort().join(" ");
});
export async function addNote(title: string) {
  "use server";
  await create({ collection: "note", data: { title } });
  return title;
}
`,
  [`${routes}/index.tsx`]: `import { query } from "@solidjs/router";
import { Button } from "karst/catalog";
import { Chat } from "karst/chat";
import { createMemo, createSignal, Loading } from "solid-js";
import { addNote, listNotes } from "../notes";

const notes = query(listNotes, "notes");

export default function Home() {
  const titles = createMemo(() => notes());
  const [added, setAdded] = createSignal("");
  return (
    <main id="home">
      <span id="add"><Button onClick={() => void addNote("from-page").then(setAdded)}>Add</Button></span>
      <p id="added">{added()}</p>
      <Loading fallback={<p id="pending">reading</p>}><p id="titles">{titles()}</p></Loading>
      <Chat conversation={undefined} />
    </main>
  );
}
`,
  // Its wait calls `setTimeout`, which only an ES module server may, with an inline callback, which
  // the browser runtime's server needs to keep the request.
  [`${routes}/api/notes.ts`]: `"use esm";
import { create, find } from "karst/db";

let held = false;
let released = false;

export async function GET() {
  return { titles: (await find({ collection: "note" })).map((row) => row.title).sort(), held };
}
export async function POST(event: { request: Request }) {
  const body = (await event.request.json()) as { title?: string; step?: "read" | "hold" | "release" };
  if (body.step === "release") {
    released = true;
    return new Response(null, { status: 204 });
  }
  await create({ collection: "note", data: { title: body.title ?? "" } });
  if (body.step === "read") await find({ collection: "note" });
  if (body.step === "hold") {
    held = true;
    while (!released) await new Promise((resolve) => setTimeout(() => resolve(undefined), 20));
  }
  return new Response(null, { status: 201 });
}
`,
  [`${routes}/(app).tsx`]: `import type { JSX } from "@solidjs/web";

export default function AppLayout(props: { children?: JSX.Element }) {
  return <section id="app-layout" class="mx-auto max-w-3xl p-4">{props.children}</section>;
}
`,
  [`${routes}/(app)/docs.tsx`]: `import type { JSX } from "@solidjs/web";
import "../../docs.css";

export default function DocsLayout(props: { children?: JSX.Element }) {
  return <div id="docs-layout" class="grid gap-3 md:grid-cols-[12rem_1fr]"><i id="mark" class="docs-mark" />{props.children}</div>;
}
`,
  "src/docs.css": `.docs-mark {
  display: block;
  width: 1px;
  height: 1px;
  background-image: url("./mark.png");
}
`,
  [`${routes}/(app)/docs/[slug].tsx`]: `import { Plus } from "@lucide/solid";
import { query, useParams } from "@solidjs/router";
import { find } from "karst/db";
import { createMemo, createSignal, Loading } from "solid-js";

const LABEL = "nested";

// A server function that closes over a module value.
async function countFor(slug: string) {
  "use server";
  return \`\${LABEL}:\${slug}:\${(await find({ collection: "note" })).length}\`;
}

export default function Doc() {
  const params = useParams();
  const [inline, setInline] = createSignal("");
  const [nested, setNested] = createSignal("");
  // A read declared in the component, as the catalog's record list declares its loader.
  const local = query(async () => {
    "use server";
    return \`local:\${(await find({ collection: "note" })).length}\`;
  }, "local-read");
  const localRead = createMemo(() => local());
  return (
    <article id="doc" class="rounded-lg border p-2 text-sm hover:bg-black/5">
      <p id="slug">{params.slug}</p>
      <Loading fallback={<p id="local-pending">reading</p>}><p id="local-read">{localRead()}</p></Loading>
      <Plus id="plus" class="size-4" />
      <button
        id="inline"
        onClick={async () =>
          setInline(
            await (async () => {
              "use server";
              return \`inline:\${(await find({ collection: "note" })).length}\`;
            })(),
          )
        }
      >
        inline
      </button>
      <button id="nested" onClick={async () => setNested(await countFor(params.slug!))}>nested</button>
      <p id="inline-result">{inline()}</p>
      <p id="nested-result">{nested()}</p>
    </article>
  );
}
`,
  [`${routes}/(app)/docs/[...rest].tsx`]: `import { useParams } from "@solidjs/router";

export default function Rest() {
  const params = useParams();
  return <p id="rest" class="font-mono">{params.rest}</p>;
}
`,
  [`${routes}/flight/preloaded.tsx`]: flightPage("preloaded", true),
  [`${routes}/flight/plain.tsx`]: flightPage("plain", false, browserPage),
  [`${routes}/env.tsx`]: `import { createSignal, onSettled } from "solid-js";

async function serverEnv() {
  "use server";
  return JSON.stringify({ env: import.meta.env });
}

export default function Env() {
  const [server, setServer] = createSignal("");
  onSettled(() => void serverEnv().then(setServer));
  // The client and the Worker differ only in SSR, which the server function reports.
  const env = { ...import.meta.env, SSR: undefined };
  return (
    <main>
      <pre id="client-env">{JSON.stringify({ env, title: import.meta.env.PUBLIC_TITLE })}</pre>
      <pre id="server-env">{server()}</pre>
    </main>
  );
}
`,
});

/**
 * A flight page: its rows from a query of its own, and a button that adds `from-<name>`; `browser`
 * reads `window` when the module loads.
 */
function flightPage(name: string, preload: boolean, browser = false): string {
  return `import { query } from "@solidjs/router";
import { ConfirmedAction } from "karst/catalog";
import { createMemo, Loading } from "solid-js";
import { addNote, listNotes } from "../../notes";

const notes = query(listNotes, "flight-${name}");
${preload ? "export const route = { preload: () => notes() };\n" : ""}${browser ? 'const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;\n' : ""}
export default function Flight() {
  const titles = createMemo(() => notes());
  return (
    <main id="flight"${browser ? " data-dark={String(dark)}" : ""}>
      <span id="flight-add"><ConfirmedAction label="Add" confirmation="Adds a note." confirm={false} run={() => addNote("from-${name}")} /></span>
      <Loading fallback={<p id="flight-pending">reading</p>}><p id="flight-titles">{titles()}</p></Loading>
    </main>
  );
}
`;
}

/** A project image (1x1 PNG) the docs stylesheet names with a relative `url()`. */
export const MARK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** A static file the export's `public/` holds, which both Cloudflare builds serve as an asset. */
export const PUBLIC_FILE = { path: "public/karst-public.txt", text: "served from public/\n" };

/**
 * T5's Cloudflare requests against a served build: the HTTP route creates and lists, the page
 * lists and adds through server functions (server-rendered when `ssr`), a write inside a core
 * action answers with the preloaded page's query (single flight, {@link cloudflareFlight}) and the
 * plain page reads again after it, save-at-end refuses a read after an unsaved write, a commit-time
 * unique collision is a 409, a server-function call from another build is a 409, and `public/` is
 * served. `image` is false for an app whose docs stylesheet names no image (a karstbox starter
 * holds no image beside its stylesheet).
 */
export interface CloudflareObservations {
  readonly clientEnv: string;
  readonly serverEnv: string;
  /** The stylesheets the home page links, in order. */
  readonly stylesheets: readonly { readonly href: string; readonly text: string }[];
}

export async function cloudflareRequests(
  origin: string,
  log: () => string,
  ssr: boolean,
  image = true,
): Promise<CloudflareObservations> {
  const observed = {
    clientEnv: "",
    serverEnv: "",
    stylesheets: [] as { href: string; text: string }[],
  };
  const json = { accept: "application/json", "content-type": "application/json" };
  const notes = `${origin}/api/notes`;
  const post = (body: object) =>
    fetch(notes, { method: "POST", headers: json, body: JSON.stringify(body) });
  const listed = async () =>
    (await (await fetch(notes, { headers: json })).json()) as {
      titles: string[];
      held: boolean;
    };
  const created = await post({ title: "from-route" });
  expect(created.status, `${await created.text()}\n${log()}`).toBe(201);
  expect((await listed()).titles).toEqual(["from-route"]);
  expect(await (await fetch(`${origin}/karst-public.txt`)).text(), log()).toBe(PUBLIC_FILE.text);

  // The page lists the saved rows and adds one through a server function.
  if (ssr) {
    const document = await (await fetch(`${origin}/`, { headers: { accept: "text/html" } })).text();
    expect(document, log()).toMatch(/<p[^>]* id="titles"[^>]*>from-route<\/p>/u);
    expect(document).toMatch(/<button[^>]*>Add<\/button>/u);
  }
  const browser = await launchChrome();
  let call: { url: string; headers: Record<string, string>; body: Buffer | null } | undefined;
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/_server"))
        call ??= { url: request.url(), headers: request.headers(), body: request.postDataBuffer() };
    });
    const text = (selector: string) => () =>
      page
        .locator(selector)
        .textContent({ timeout: 1_000 })
        .catch(() => null);
    await page.goto(`${origin}/`);
    await expect.poll(text("#titles"), { timeout: 60_000, interval: 250 }).toBe("from-route");
    await page.locator("#add button").click();
    await expect.poll(text("#added"), { timeout: 60_000, interval: 250 }).toBe("from-page");
    await page.reload();
    await expect
      .poll(text("#titles"), { timeout: 60_000, interval: 250 })
      .toBe("from-page from-route");
    expect(pageErrors, log()).toEqual([]);

    // A dynamic page inside a route group's layout and a nested layout, with a Lucide icon and an
    // inline and a nested server function; a catch-all page beside it.
    await page.goto(`${origin}/docs/intro`);
    await expect.poll(text("#app-layout #docs-layout #slug"), { timeout: 60_000 }).toBe("intro");
    // Its GET answers in client mode too, where no server render declared it (no 405).
    await expect.poll(text("#local-read"), { timeout: 60_000 }).toBe("local:2");
    // Styled: a Tailwind class and a project stylesheet's image, whose URL serves its bytes.
    const styled = await page.evaluate(() => ({
      display: getComputedStyle(document.querySelector("#docs-layout")!).display,
      image: getComputedStyle(document.querySelector("#mark")!).backgroundImage,
    }));
    expect(styled.display, log()).toBe("grid");
    if (image) {
      const url = /^url\("(.+)"\)$/u.exec(styled.image)?.[1];
      expect(url, styled.image).toBeDefined();
      const served = await fetch(new URL(url!, origin));
      expect(served.status, url).toBe(200);
      expect(Buffer.from(await served.arrayBuffer()).equals(MARK_PNG), url).toBe(true);
    }
    expect(await page.locator("svg#plus.lucide").count(), log()).toBe(1);
    await page.locator("#inline").click();
    await expect.poll(text("#inline-result"), { timeout: 60_000 }).toBe("inline:2");
    await page.locator("#nested").click();
    await expect.poll(text("#nested-result"), { timeout: 60_000 }).toBe("nested:intro:2");
    await page.goto(`${origin}/docs/a/b/c`);
    await expect.poll(text("#docs-layout #rest"), { timeout: 60_000 }).toBe("a/b/c");
    await page.goto(`${origin}/env`);
    await expect.poll(text("#server-env"), { timeout: 60_000 }).toMatch(/^\{/u);
    observed.clientEnv = (await text("#client-env")()) ?? "";
    observed.serverEnv = (await text("#server-env")()) ?? "";

    await cloudflareFlight(page, origin, log, ["from-page", "from-route"]);
    expect(pageErrors, log()).toEqual([]);
  } finally {
    await browser.close();
  }

  // The page's call, replayed as another build's client, is refused before it runs.
  expect(call, "the page called a server function").toBeDefined();
  const stale = await fetch(call!.url, {
    method: "POST",
    headers: { ...call!.headers, "x-server-function-build": "0000000000000000" },
    ...(call!.body === null ? {} : { body: new Uint8Array(call!.body) }),
  });
  expect(stale.status, log()).toBe(409);

  // Save-at-end refuses a read of a collection the request wrote, and saves nothing.
  const refused = await post({ title: "refused", step: "read" });
  expect([refused.status, await refused.json()], log()).toEqual([
    400,
    expect.objectContaining({
      code: "KST_READ_AFTER_UNSAVED_WRITE",
      repair: expect.objectContaining({ id: "read-before-writing" }),
    }),
  ]);

  // A unique title the held request checked before the other one saved it: the collision
  // is found only when the held request saves, which fails and saves nothing.
  const holding = post({ title: "same", step: "hold" });
  await expect
    .poll(async () => (await listed()).held, { timeout: 30_000, interval: 100 })
    .toBe(true);
  expect((await post({ title: "same" })).status).toBe(201);
  expect((await post({ step: "release" })).status).toBe(204);
  const collided = await holding;
  expect([collided.status, await collided.json()], log()).toEqual([
    409,
    expect.objectContaining({ code: "KST_UNIQUE_FIELD_CONFLICT" }),
  ]);
  expect((await listed()).titles).toEqual([
    "from-page",
    "from-plain",
    "from-preloaded",
    "from-route",
    "same",
  ]);

  const shell = await (await fetch(`${origin}/`, { headers: { accept: "text/html" } })).text();
  for (const [, href] of shell.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/gu))
    observed.stylesheets.push({
      href: href!,
      text: await (await fetch(new URL(href!, origin))).text(),
    });
  expect(observed.stylesheets, log()).not.toEqual([]);
  return observed;
}

/**
 * Single flight on the two flight pages, `saved` the titles already saved: a write inside a core
 * action asks for it, and the server answers with the preloaded page's query folded in, so the
 * Router does not read it again. Without a preload the answer carries no flight data and the Router
 * reads again. `folds` false is a server whose lazy Router import fails (a `browserPage` export in
 * client mode): no write folds, every write still succeeds, and the Router reads again.
 */
export async function cloudflareFlight(
  page: import("playwright").Page,
  origin: string,
  log: () => string,
  saved: readonly string[],
  folds = true,
): Promise<void> {
  // The page keeps each `/_server` POST answer's text, read from a clone in the page. CDP keeps no
  // body for it: Chrome 151 marks a `Cache-Control: no-store` answer `net::ERR_ABORTED` when page
  // script reads its body in more than one step with a gap (the stock `deserializeStream` imports
  // its decoder after the first frame), although the page received every byte, so Playwright's
  // `response.text()` fails.
  await page.addInitScript(() => {
    const bodies: Promise<string>[] = [];
    (window as unknown as { __flightBodies: Promise<string>[] }).__flightBodies = bodies;
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const request = input instanceof Request ? input : undefined;
      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (method === "POST" && url.pathname.startsWith("/_server"))
        bodies.push(response.clone().text());
      return response;
    };
  });
  const rows = [...saved];
  for (const [name, preloaded] of [
    ["preloaded", true],
    ["plain", false],
  ] as const) {
    await page.goto(`${origin}/flight/${name}`);
    await expect.poll(text(page, "#flight-titles"), { timeout: 60_000 }).toBe(rows.join(" "));
    const sent: string[] = [];
    const record = (request: import("playwright").Request) => {
      if (new URL(request.url()).pathname.startsWith("/_server")) sent.push(request.method());
    };
    page.on("request", record);
    const written = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.startsWith("/_server"),
      { timeout: 60_000 },
    );
    await page.locator("#flight-add button").click();
    const response = await written;
    rows.push(`from-${name}`);
    rows.sort();
    await expect.poll(text(page, "#flight-titles"), { timeout: 60_000 }).toBe(rows.join(" "));
    page.off("request", record);
    const read = await page.evaluate(async () => {
      const [first] = (window as unknown as { __flightBodies: Promise<string>[] }).__flightBodies;
      return first === undefined ? null : await first;
    });
    expect(read, `${name}: the page read no /_server POST answer\n${log()}`).not.toBeNull();
    const body = read!;
    expect(
      {
        asked: await response.request().headerValue("x-single-flight"),
        folded: response.headers()["x-single-flight"] ?? null,
        rows: body.includes(rows.join(" ")),
        readAgain: sent.includes("GET"),
      },
      `${name}: ${body}\n${log()}`,
    ).toEqual(
      preloaded && folds
        ? { asked: "true", folded: "true", rows: true, readAgain: false }
        : { asked: "true", folded: null, rows: false, readAgain: true },
    );
  }
}

/**
 * {@link cloudflareFlight} in a browser of its own over an empty database, after the HTTP route
 * saves one row: a write's answer holds the whole list only when it folds the page's query.
 */
export async function cloudflareFlightOnly(
  origin: string,
  log: () => string,
  folds: boolean,
): Promise<void> {
  const created = await fetch(`${origin}/api/notes`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ title: "from-route" }),
  });
  expect(created.status, `${await created.text()}\n${log()}`).toBe(201);
  const browser = await launchChrome();
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await cloudflareFlight(page, origin, log, ["from-route"], folds);
    expect(pageErrors, log()).toEqual([]);
  } finally {
    await browser.close();
  }
}

function launchChrome() {
  const { chromium } = createRequire(join(REPO, "packages/client-compiler/package.json"))(
    "playwright",
  ) as typeof import("playwright");
  return chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
}

function text(page: import("playwright").Page, selector: string) {
  return () =>
    page
      .locator(selector)
      .textContent({ timeout: 1_000 })
      .catch(() => null);
}
