import { describe, expect, test } from "vitest";

import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";

import { deriveProject, normalizeOptionsForDerive } from "@karst/authoring";
import {
  fileRouteInventoryV1,
  fileRouteModuleFactsV1,
  normalizeProjectModules,
  splitFileEnvelope,
} from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { asReleaseImageId } from "@karst/atlas";

import { compileRevisionImage } from "../../authoring/src/client-revision";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { frozenClientLibraryFixture } from "../../client-compiler/test/frozen-client-library-fixture";

import {
  assertStrictGuidanceSurfaces,
  classifyTsxFenceInfo,
  extractStrictGuidanceFences,
  strictGuidanceFenceViolations,
  type DeclaredTsxFenceTag,
} from "../src/guidance-fences";
import { GUIDANCE } from "../src/guidance.gen";
import { preCapabilityProjection } from "../src/serving";
import { normalizeGuidanceModule } from "./normalize-guidance";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

// Conformance family: every TSX fence in every SERVED topic is pinned to the
// project normalization gate.
// Guidance that teaches a pattern the gate refuses is worse than no guidance. The subject is the
// generated GUIDANCE bundle the agent actually reads. Topics come from GUIDANCE.
// `gen-guidance --check` and this family independently assert that every served
// delimiter has the one strict lexical form; this family and the generator then share discovery of
// that form instead of maintaining two CommonMark-shape enumerations.

interface Fence {
  readonly topic: string;
  readonly line: number;
  readonly info: string;
  readonly tag?: DeclaredTsxFenceTag;
  readonly code: string;
}

interface ExpectedFence {
  readonly topic: string;
  readonly source: string;
}

interface ExpectedRejection extends ExpectedFence {
  readonly code: string;
  readonly reason: string;
}

/** The topics whose fences are server project modules. */
const SERVER_TOPICS: ReadonlySet<string> = new Set(["server-operations", "data", "auth"]);

const EXPECTED_TOPIC_COUNTS = {
  // Program modules are pinned to the program assembly, not to application project
  // normalization (`programs-guidance.test.ts`).
  programs: { tsx: 3, "tsx-reject": 0, "tsx-sketch": 0 },
  "server-operations": { tsx: 6, "tsx-reject": 0, "tsx-sketch": 0 },
  data: { tsx: 5, "tsx-reject": 0, "tsx-sketch": 0 },
  auth: { tsx: 3, "tsx-reject": 0, "tsx-sketch": 0 },
  solid: { tsx: 3, "tsx-reject": 0, "tsx-sketch": 18 },
  design: { tsx: 1, "tsx-reject": 0, "tsx-sketch": 0 },
  storage: { tsx: 1, "tsx-reject": 0, "tsx-sketch": 0 },
} as const;

/** The topics whose exact fences are client modules. */
const CLIENT_MODULE_TOPICS = ["solid", "design"] as const;

const EXPECTED_SOLID_ADMISSIONS: readonly ExpectedFence[] = CLIENT_MODULE_TOPICS.flatMap((topic) =>
  extractStrictGuidanceFences(GUIDANCE[topic].text)
    .filter((fence) => fence.info === "tsx")
    .map((fence) => ({ topic, source: fence.source })),
);

const EXPECTED_ADMISSIONS: readonly ExpectedFence[] = Object.entries(GUIDANCE)
  .filter(([topic]) => !SERVER_TOPICS.has(topic) && topic !== "programs")
  .flatMap(([topic, guidance]) =>
    extractStrictGuidanceFences(guidance.text)
      .filter(
        (fence) => classifyTsxFenceInfo(fence.info).kind === "declared" && fence.info === "tsx",
      )
      .map((fence) => ({ topic, source: fence.source })),
  );

const EXPECTED_REJECTIONS: readonly ExpectedRejection[] = [];

// The Solid primitives solid.md shows only as sketches, booted beside its exact fences.
const SOLID_RUNTIME_FIXTURES = {
  counter: `import {createMemo, createSignal} from "solid-js";

export function Counter() {
  const [count, setCount] = createSignal(0);
  const doubled = createMemo(() => count() * 2);
  return <button onClick={() => setCount(n => n + 1)}>{count()} / {doubled()}</button>;
}
`,
  props: `export function Caption(props: { label: string }) {
  return <span>{props.label}</span>;
}

export function InitialCaption({label: initialLabel}: { label: string }) {
  return <span>{initialLabel}</span>;
}
`,
  notice: `import {Dynamic, Portal} from "@solidjs/web";

export function Notice(props: { level: 1 | 2; text: string }) {
  return (
    <Portal>
      <Dynamic component={props.level === 1 ? "h1" : "h2"}>{props.text}</Dynamic>
    </Portal>
  );
}
`,
  effect: `import {createEffect} from "solid-js";

export function PageTitle(props: { title: string }) {
  createEffect(
    () => props.title,
    title => {
      const previous = document.title;
      document.title = title;
      return () => {
        document.title = previous;
      };
    },
  );
  return <span>{props.title}</span>;
}
`,
  settled: `import {createSignal, onSettled} from "solid-js";

export function ViewportWidth() {
  const [width, setWidth] = createSignal(0);
  onSettled(() => {
    const resize = () => setWidth(window.innerWidth);
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  });
  return <span>{width()}</span>;
}
`,
} as const;

const SERVER_GUIDANCE_ARTIFACT_PINS = Object.freeze({
  programId: "program:guidance-server-operations",
  activationId: "activation:guidance-server-operations",
});

/** File pages and the starters' Router root and entry, around a page example's own files. */
const FILE_PAGES = { directory: "src/routes", pages: "files" } as const;
const FILE_PAGES_ROOT = [
  {
    path: "src/router.ts",
    source:
      'import { pageRoutes } from "virtual:file-routes";\n' +
      'import { createRouter } from "@solidjs/router";\n' +
      'import { fileRoutes } from "@solidjs/router/fs";\n' +
      "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });",
  },
  {
    path: "src/app.tsx",
    source:
      'import { Router } from "./router";\n' +
      "export default function App() { return <Router>{(props) => props.children}</Router>; }",
  },
];

/** The file-route inventory of a page example under file pages, with the starters' root. */
async function filePagesInventory(files: readonly { path: string; source: string }[]) {
  const project = await normalizeProjectModules([...files, ...FILE_PAGES_ROOT], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(),
    routing: FILE_PAGES,
    admitsVehicleSpecifier: () => true,
  });
  const modules = new Map(project.files.map((file) => [file.path, file.nf]));
  const facts = project.files.flatMap((file) => {
    const row = fileRouteModuleFactsV1(
      { moduleAt: (path: string) => modules.get(path) as never },
      FILE_PAGES,
      file.path,
      file.nf,
    );
    return row === undefined ? [] : [row];
  });
  const inventory = fileRouteInventoryV1({
    routing: FILE_PAGES,
    modules: facts,
    reservedHostPath: () => undefined,
  });
  return {
    diagnostics: inventory.diagnostics,
    pages: inventory.entries.map((entry) => [entry.file, entry.routePath]),
  };
}

function fences(topic: string, markdown: string): Fence[] {
  return extractStrictGuidanceFences(markdown).flatMap((fence) => {
    const classification = classifyTsxFenceInfo(fence.info);
    if (classification.kind === "not-tsx") return [];
    return [
      {
        topic,
        line: fence.line,
        info: classification.normalized,
        tag: classification.kind === "declared" ? classification.tag : undefined,
        code: fence.source,
      },
    ];
  });
}

async function verdict(source: string): Promise<{ ok: boolean; code?: string; message: string }> {
  const result = await normalizeGuidanceModule(source);
  if (result.ok) return { ok: true, message: "ADMITTED" };
  return { ok: false, ...result.diagnostic };
}

function identity(fence: ExpectedFence | Fence): string {
  const source = "source" in fence ? fence.source : fence.code;
  return `${fence.topic}\u0000${source}`;
}

function location(fence: Fence): string {
  return `${fence.topic}:${fence.line}`;
}

const PRE_CAPABILITY_TOPICS = new Set(preCapabilityProjection().topicNames);
const SERVED_GUIDANCE = Object.entries(GUIDANCE).filter(([topic]) =>
  PRE_CAPABILITY_TOPICS.has(topic),
);
const BLOCKS = SERVED_GUIDANCE.flatMap(([topic, guidance]) => fences(topic, guidance.text));
const SERVER_GUIDANCE_BLOCKS = BLOCKS.filter((block) => SERVER_TOPICS.has(block.topic));
const SERVER_PROJECT_BLOCKS = SERVER_GUIDANCE_BLOCKS.filter(
  (block) => block.tag === "tsx" && block.code.includes("// file: "),
);
const SERVER_REJECTION_BLOCKS = SERVER_GUIDANCE_BLOCKS.filter(
  (block) => block.tag === "tsx-reject",
);
const STRICT_FENCES = SERVED_GUIDANCE.flatMap(([topic, guidance]) =>
  extractStrictGuidanceFences(guidance.text).map((fence) => ({
    topic,
    ...fence,
    classification: classifyTsxFenceInfo(fence.info),
  })),
);
const servedExpected = <T extends ExpectedFence>(rows: readonly T[]): readonly T[] =>
  rows.filter((row) => PRE_CAPABILITY_TOPICS.has(row.topic));
const SERVED_EXPECTED_ADMISSIONS = servedExpected(EXPECTED_ADMISSIONS);
const SERVED_EXPECTED_REJECTIONS = servedExpected(EXPECTED_REJECTIONS);
const EXPECTED_CLIENT_MODULE_ADMISSIONS = SERVED_EXPECTED_ADMISSIONS.filter((fence) =>
  (CLIENT_MODULE_TOPICS as readonly string[]).includes(fence.topic),
);
const EXPECTED_CLIENT_MODULE_IDENTITIES = new Set(EXPECTED_CLIENT_MODULE_ADMISSIONS.map(identity));

describe("served guidance TSX fences are pinned to project normalization", () => {
  test("gen-guidance rejects a malformed topic at its topic, section, and line", () => {
    const malformed = "# mutation-topic\n\n## broken\n- ```tsx\nconst x = 1;\n- ```\n";

    expect(() =>
      assertStrictGuidanceSurfaces(
        [
          { topic: "mutation-topic", section: "text", text: malformed },
          {
            topic: "mutation-topic",
            section: 'sections["broken"]',
            text: "## broken\n- ```tsx\nconst x = 1;\n- ```\n",
          },
        ],
        "gen-guidance",
      ),
    ).toThrow(/mutation-topic sections\["broken"\] line 2: contains a forbidden fence run/);
  });

  test("gen-guidance rejects an unclosed fence at its opener line", () => {
    const unclosed = "```tsx\nconst a = 1;";

    expect(() =>
      assertStrictGuidanceSurfaces(
        [{ topic: "mutation-topic", section: 'sections["broken"]', text: unclosed }],
        "gen-guidance",
      ),
    ).toThrow(
      /gen-guidance: mutation-topic sections\["broken"\] line 1: opening fence has no matching bare closing delimiter/,
    );
    expect(extractStrictGuidanceFences(unclosed)).toEqual([]);
  });

  test("gen-guidance rejects an info-bearing close before two fences can merge", () => {
    const merged = "```tsx\nconst a = 1;\n```tsx\nconst b = 2;\n```";

    expect(() =>
      assertStrictGuidanceSurfaces(
        [{ topic: "mutation-topic", section: 'sections["broken"]', text: merged }],
        "gen-guidance",
      ),
    ).toThrow(
      /gen-guidance: mutation-topic sections\["broken"\] line 3: an open fence must be closed by a bare delimiter; info strings are not permitted/,
    );
    expect(extractStrictGuidanceFences(merged)).toEqual([]);
  });

  test.each([
    ["NBSP", "\u00a0"],
    ["form feed", "\u000c"],
    ["vertical tab", "\u000b"],
  ])("validator and extractor share the bare-close rule for %s", (_name, whitespace) => {
    const markdown = `\`\`\`tsx\nconst x = 1;\n\`\`\`${whitespace}`;

    expect(strictGuidanceFenceViolations(markdown)).toEqual([]);
    expect(extractStrictGuidanceFences(markdown)).toEqual([
      { line: 1, endLine: 3, info: "tsx", source: "const x = 1;" },
    ]);
  });

  test("precondition: every served text and section has only strict fence delimiters", () => {
    const failures = Object.entries(GUIDANCE).flatMap(([topic, guidance]) => [
      ...strictGuidanceFenceViolations(guidance.text).map(
        (violation) => `${topic} text line ${violation.line}: ${violation.reason}`,
      ),
      ...guidance.sections.flatMap((section) =>
        strictGuidanceFenceViolations(section.text).map(
          (violation) =>
            `${topic} sections[${JSON.stringify(section.heading)}] line ${violation.line}: ` +
            violation.reason,
        ),
      ),
    ]);

    expect(failures).toEqual([]);
  });

  test("every strict served fence is classified; JSON, JS fragments and tsx-sketch stay outside normalization", () => {
    expect(SERVED_GUIDANCE.map(([topic]) => topic).sort()).toEqual(
      preCapabilityProjection().topicNames,
    );
    expect(
      BLOCKS.filter((block) => block.tag === undefined).map(
        (block) => `${location(block)} has unrecognized info string \`${block.info}\``,
      ),
    ).toEqual([]);
    expect(
      STRICT_FENCES.filter((fence) => fence.classification.kind === "not-tsx").map(
        (fence) => `${fence.topic} ${fence.info}`,
      ),
      // The enum guard and the date conversion are fragments, not complete TSX admission
      // claims; template requests, the attachment declaration, the app.update theme request, upload
      // fills and the starting-data tool calls (an untagged fence) remain protocol data.
    ).toEqual(
      [
        "application json",
        "attached-programs json",
        "data ts",
        "data js",
        "data ",
        "design json",
        "design css",
        "storage json",
        "storage json",
        "templates json",
        "templates json",
        "templates json",
      ].filter((entry) => PRE_CAPABILITY_TOPICS.has(entry.split(" ")[0]!)),
    );
    expect(BLOCKS.filter((block) => block.tag === "tsx-sketch")).toHaveLength(
      EXPECTED_TOPIC_COUNTS.solid["tsx-sketch"],
    );
  });

  test("the served bundle carries the complete, non-vacuous fence census", () => {
    const actual = Object.fromEntries(
      Object.keys(EXPECTED_TOPIC_COUNTS)
        .filter((topic) => PRE_CAPABILITY_TOPICS.has(topic))
        .map((topic) => {
          const blocks = BLOCKS.filter((block) => block.topic === topic);
          return [
            topic,
            {
              tsx: blocks.filter((block) => block.tag === "tsx").length,
              "tsx-reject": blocks.filter((block) => block.tag === "tsx-reject").length,
              "tsx-sketch": blocks.filter((block) => block.tag === "tsx-sketch").length,
            },
          ];
        }),
    );
    const expected = Object.fromEntries(
      Object.entries(EXPECTED_TOPIC_COUNTS).filter(([topic]) => PRE_CAPABILITY_TOPICS.has(topic)),
    );
    expect(actual).toEqual(expected);
    expect(BLOCKS, "the served TSX-fence census changed").toHaveLength(
      Object.values(expected).reduce(
        (total, count) => total + count.tsx + count["tsx-reject"] + count["tsx-sketch"],
        0,
      ),
    );
  });

  test("native server-operation fences are in the served census", () => {
    expect(PRE_CAPABILITY_TOPICS.has("server-operations")).toBe(true);
    expect(BLOCKS.some((block) => block.topic === "server-operations")).toBe(true);
    expect(SERVER_PROJECT_BLOCKS).toHaveLength(13);
    expect(SERVER_REJECTION_BLOCKS).toHaveLength(0);
  });

  test("every served standalone native server-operation fence admits at normalization", async () => {
    const standalone = SERVER_GUIDANCE_BLOCKS.filter(
      (block) => block.tag === "tsx" && !block.code.includes("// file: "),
    );
    expect(standalone).toHaveLength(1);
    for (const block of standalone) {
      const result = await verdict(block.code);
      expect(result.ok, `${location(block)} must admit at normalization: ${result.message}`).toBe(
        true,
      );
    }
  });

  test("the default server-module tier admits local helpers and clock access", async () => {
    const files = [
      {
        path: "app/ops.tsx",
        source: `"use server";
function stamp(name: string) { return name + ":" + Date.now(); }
export function label(name: string): string { return stamp(name); }
`,
      },
    ];
    const derived = await deriveProject(files);
    expect(derived.files.map((file) => file.path)).toEqual(["app/ops.tsx"]);
  });

  test("application client-module examples admit through the production module seam", async () => {
    const admits = BLOCKS.filter(
      (block) => block.tag === "tsx" && EXPECTED_CLIENT_MODULE_IDENTITIES.has(identity(block)),
    );
    expect(admits.map(identity).sort()).toEqual(
      EXPECTED_CLIENT_MODULE_ADMISSIONS.map(identity).sort(),
    );
    expect(admits).toHaveLength(4);
    for (const taught of admits) {
      const files = splitFileEnvelope(taught.code);
      const project = await normalizeProjectModules(files, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        ...normalizeOptionsForDerive(),
      });
      expect(project.files.map((file) => file.path).sort()).toEqual(
        files.map((file) => file.path).sort(),
      );
    }
  });

  test("every served schema, seed and storage example admits", async () => {
    const examples = SERVED_EXPECTED_ADMISSIONS.filter((fence) => fence.topic !== "solid");
    expect(examples.length).toBeGreaterThan(0);
    for (const example of examples) {
      const result = await verdict(example.source);
      expect(result.ok, `${example.topic}: ${result.message}`).toBe(true);
    }
  });

  test("solid.md's exact fences and the sketched primitives compile, boot, update, and dispose on the selected browser runtime", async () => {
    const byExport = (name: string): string => {
      const matches = EXPECTED_SOLID_ADMISSIONS.filter((fence) =>
        fence.source.includes(`export function ${name}`),
      );
      expect(matches, `${name} must identify one exact client fence`).toHaveLength(1);
      return matches[0]!.source;
    };
    const sources = [
      { path: "app/guide-counter.tsx", source: SOLID_RUNTIME_FIXTURES.counter },
      { path: "app/guide-props.tsx", source: SOLID_RUNTIME_FIXTURES.props },
      { path: "app/guide-rows.tsx", source: byExport("Rows") },
      { path: "app/guide-selection.tsx", source: byExport("Selection") },
      { path: "app/guide-notice.tsx", source: SOLID_RUNTIME_FIXTURES.notice },
      { path: "app/guide-effect.tsx", source: SOLID_RUNTIME_FIXTURES.effect },
      { path: "app/guide-settled.tsx", source: SOLID_RUNTIME_FIXTURES.settled },
      { path: "app/guide-theme.tsx", source: byExport("RecipeSummary") },
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
import { Counter } from "./guide-counter";
import { Caption, InitialCaption } from "./guide-props";
import { Rows } from "./guide-rows";
import { Selection } from "./guide-selection";
import { Notice } from "./guide-notice";
import { PageTitle } from "./guide-effect";
import { ViewportWidth } from "./guide-settled";
import { RecipeSummary } from "./guide-theme";

export function App() {
  const [label, setLabel] = createSignal("one");
  const [rows, setRows] = createSignal([
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ]);
  const [selected, setSelected] = createSignal({ label: "A" });
  const [title, setTitle] = createSignal("one");
  const [level, setLevel] = createSignal<1 | 2>(1);
  return (
    <main>
      <section id="counter"><Counter /></section>
      <button id="update-props" onClick={() => setLabel("two")}>props</button>
      <section id="props"><Caption label={label()} /><InitialCaption label={label()} /></section>
      <button id="reorder-rows" onClick={() => setRows(previous => [
        previous[1],
        previous[0],
      ])}>reorder</button>
      <button id="replace-rows" onClick={() => setRows([
        { id: "b", label: "B2" },
        { id: "a", label: "A2" },
      ])}>replace</button>
      <section id="rows"><Rows rows={rows()} /></section>
      <button id="update-selection" onClick={() => setSelected({ label: "B" })}>select</button>
      <section id="selection"><Selection selected={selected()} /></section>
      <button id="update-notice" onClick={() => setLevel(2)}>notice</button>
      <section id="notice"><Notice level={level()} text="ported" /></section>
      <button id="update-title" onClick={() => setTitle("two")}>title</button>
      <section id="effect"><PageTitle title={title()} /></section>
      <section id="settled"><ViewportWidth /></section>
      <section id="theme"><RecipeSummary title="Pad thai" note="25 minutes" /></section>
    </main>
  );
}
`,
      },
    ];
    expect(new Set(["Rows", "Selection", "RecipeSummary"].map((name) => byExport(name)))).toEqual(
      new Set(
        EXPECTED_SOLID_ADMISSIONS.filter((fence) => !fence.source.includes("createRouter(")).map(
          (fence) => fence.source,
        ),
      ),
    );

    const project = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive(),
    });
    const library = await frozenClientLibraryFixture();
    const clientEcosystemBuilder = Object.assign(
      async () => {
        throw new TypeError("the Solid guidance proof has no foreign ecosystem imports");
      },
      { library },
    );
    const published = new Map<string, Uint8Array>();
    const manifest = await compileRevisionImage({
      project,
      projectId: "ai2-solid-guidance",
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
        project,
        Object.freeze({
          sessionId: "guidance-fences-conformance",
          walEpoch: "guidance-fences-conformance-v1",
          seq: 0,
          projectId: `npr2_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        }),
      ),
      preferredModule: "app/main.tsx",
      clientEcosystemBuilder,
      ports: {
        publish: async (modules) => {
          for (const module of modules) published.set(module.url, module.bytes);
          return {
            imageId: asReleaseImageId(`b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`),
          };
        },
      },
    });
    expect(manifest.entry).toBe("app/main.tsx#App");
    expect(manifest.library[0]?.hash).toBe(library.hash);
    expect(published.has(manifest.cold.url)).toBe(true);
    const coldSource = Buffer.from(published.get(manifest.cold.url)!).toString("utf8");
    expect(coldSource).toMatch(/function InitialCaption\$[^(]*\(\{\s+label: initialLabel\s+\}\)/u);

    const server = createHttpServer((request, response) => {
      const requestPath = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      if (requestPath === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end("<!doctype html><title>base</title><div id=root></div>");
        return;
      }
      const bytes = published.get(requestPath);
      if (bytes === undefined) {
        response.writeHead(404);
        response.end("missing");
        return;
      }
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      response.end(Buffer.from(bytes));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address() as AddressInfo;
    const requireFromClientExecutor = createRequire(
      new URL("../../client-compiler/package.json", import.meta.url),
    );
    const { chromium } = requireFromClientExecutor("playwright");
    let browser;
    try {
      browser = await chromium.launch({
        channel: "chrome",
        headless: true,
        args: ["--no-sandbox"],
      });
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const pageErrors: string[] = [];
      page.on("pageerror", (error: Error) => pageErrors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/`);
      await page.addScriptTag({
        type: "module",
        content: `
const revision = ${JSON.stringify(manifest)};
const evidence = globalThis.__solidGuide = {
  booted: false,
  diagnostics: [],
  titleWrites: [],
  resizeAdds: 0,
  resizeRemoves: 0,
  failure: null,
  nodeIds: new WeakMap(),
  nextNodeId: 0,
};
window.addEventListener("error", (event) => { evidence.failure = event.error?.stack ?? event.message; });
window.addEventListener("unhandledrejection", (event) => {
  evidence.failure = event.reason?.stack ?? String(event.reason);
});
let titleOwner = document;
let titleDescriptor;
while (titleOwner !== null && titleDescriptor === undefined) {
  titleDescriptor = Object.getOwnPropertyDescriptor(titleOwner, "title");
  titleOwner = Object.getPrototypeOf(titleOwner);
}
if (!titleDescriptor?.get || !titleDescriptor?.set) throw new Error("document title accessors missing");
Object.defineProperty(document, "title", {
  configurable: true,
  get: () => titleDescriptor.get.call(document),
  set: (value) => {
    evidence.titleWrites.push(String(value));
    titleDescriptor.set.call(document, value);
  },
});
const addEventListener = window.addEventListener;
const removeEventListener = window.removeEventListener;
window.addEventListener = function(type, listener, options) {
  if (type === "resize") evidence.resizeAdds += 1;
  return addEventListener.call(this, type, listener, options);
};
window.removeEventListener = function(type, listener, options) {
  if (type === "resize") evidence.resizeRemoves += 1;
  return removeEventListener.call(this, type, listener, options);
};
const library = await import(revision.library[0].url);
let broker;
broker = {
  importServed: (reference) => import(reference.url),
  importAuthored: async (request) => {
    const table = revision.authoredImportTables?.find((row) => row.tableId === request.tableId);
    const entry = table?.entries.find((row) => row.authoredSpecifier === request.authoredSpecifier);
    if (entry === undefined) throw new Error("unadmitted authored import " + request.authoredSpecifier);
    if (entry.target.kind === "module") return broker.importServed(entry.target.ref);
    const namespace = library.currentClient().projectNamespace(entry.target.namespaceId);
    if (namespace === undefined) throw new Error("project namespace missing");
    return namespace();
  },
};
const booted = await library.bootClientRevision(revision, {
  mount: document.querySelector("#root"),
  moduleBroker: broker,
  invocation: {
    accept: async () => { throw new Error("unexpected invocation"); },
    acceptServerReference: async () => { throw new Error("unexpected server reference"); },
  },
  report: (diagnostic) => evidence.diagnostics.push(diagnostic),
});
const idFor = (node) => {
  let id = evidence.nodeIds.get(node);
  if (id === undefined) {
    id = ++evidence.nextNodeId;
    evidence.nodeIds.set(node, id);
  }
  return id;
};
const rows = () => [...document.querySelectorAll("#rows > div > p")].map((node) => ({
  id: idFor(node),
  text: node.textContent,
}));
const selection = () => [...document.querySelectorAll("#selection > div > span")].map((node) => ({
  id: idFor(node),
  text: node.textContent,
}));
evidence.snapshot = () => ({
  counter: document.querySelector("#counter")?.textContent,
  props: [...document.querySelectorAll("#props > span")].map((node) => node.textContent),
  rows: rows(),
  selection: selection(),
  // Portal mounts under document.body, outside the authored section.
  notice: [...document.querySelectorAll("h1, h2")].filter((node) => node.closest("#theme") === null)
    .map((node) => node.tagName + ":" + node.textContent + ":" + (node.closest("#root") === null)),
  noticeInSection: document.querySelector("#notice")?.textContent,
  settled: document.querySelector("#settled")?.textContent,
  title: document.title,
  titleWrites: [...evidence.titleWrites],
  resizeAdds: evidence.resizeAdds,
  resizeRemoves: evidence.resizeRemoves,
  diagnostics: [...evidence.diagnostics],
  failure: evidence.failure,
});
evidence.dispose = () => booted.dispose?.();
evidence.booted = true;
`,
      });
      await page.waitForFunction(() => {
        const evidence = (
          globalThis as unknown as {
            __solidGuide?: { booted: boolean; failure: string | null };
          }
        ).__solidGuide;
        return evidence !== undefined && (evidence.booted || evidence.failure !== null);
      });
      const bootState = await page.evaluate(() => {
        const evidence = (
          globalThis as unknown as {
            __solidGuide: { booted: boolean; failure: string | null };
          }
        ).__solidGuide;
        return { booted: evidence.booted, failure: evidence.failure };
      });
      expect(bootState).toEqual({ booted: true, failure: null });
      await page.waitForFunction(() => document.querySelector("#settled")?.textContent === "800");
      const snapshot = () =>
        page.evaluate(() =>
          (
            globalThis as unknown as { __solidGuide: { snapshot(): unknown } }
          ).__solidGuide.snapshot(),
        );
      const initial = (await snapshot()) as {
        counter: string;
        props: string[];
        rows: { id: number; text: string }[];
        selection: { id: number; text: string }[];
        notice: string[];
        noticeInSection: string;
        settled: string;
        title: string;
        titleWrites: string[];
        resizeAdds: number;
        resizeRemoves: number;
        diagnostics: unknown[];
        failure: string | null;
      };
      expect(initial).toMatchObject({
        counter: "0 / 0",
        props: ["one", "one"],
        notice: ["H1:ported:true"],
        noticeInSection: "",
        settled: "800",
        title: "one",
        titleWrites: ["one"],
        resizeAdds: 1,
        resizeRemoves: 0,
        diagnostics: [],
      });
      expect(initial.rows.map((row) => row.text)).toEqual([
        "0: A",
        "1: B",
        "0: A",
        "1: B",
        "0: A",
        "1: B",
      ]);
      expect(initial.selection.map((row) => row.text)).toEqual(["A", "A"]);

      await page.click("#counter button");
      await page.waitForFunction(() => document.querySelector("#counter")?.textContent === "1 / 2");
      await page.click("#update-props");
      await page.waitForFunction(
        () => document.querySelector("#props > span")?.textContent === "two",
      );
      const propsUpdated = ((await snapshot()) as typeof initial).props;

      await page.click("#reorder-rows");
      await page.waitForFunction(() => document.querySelector("#rows p")?.textContent === "0: B");
      const reordered = (await snapshot()) as typeof initial;
      expect(reordered.rows.map((row) => row.text)).toEqual([
        "0: B",
        "1: A",
        "0: B",
        "1: A",
        "0: B",
        "1: A",
      ]);
      expect(reordered.rows.slice(0, 2).map((row) => row.id)).toEqual([
        initial.rows[1]!.id,
        initial.rows[0]!.id,
      ]);
      expect(reordered.rows.slice(2, 4).map((row) => row.id)).toEqual(
        initial.rows.slice(2, 4).map((row) => row.id),
      );
      expect(reordered.rows.slice(4, 6).map((row) => row.id)).toEqual([
        initial.rows[5]!.id,
        initial.rows[4]!.id,
      ]);

      await page.click("#replace-rows");
      await page.waitForFunction(() => document.querySelector("#rows p")?.textContent === "0: B2");
      const replaced = (await snapshot()) as typeof initial;
      expect(replaced.rows.slice(0, 2).map((row) => row.id)).not.toEqual(
        reordered.rows.slice(0, 2).map((row) => row.id),
      );
      expect(replaced.rows.slice(2, 4).map((row) => row.id)).toEqual(
        reordered.rows.slice(2, 4).map((row) => row.id),
      );
      expect(replaced.rows.slice(4, 6).map((row) => row.id)).toEqual(
        reordered.rows.slice(4, 6).map((row) => row.id),
      );

      await page.click("#update-selection");
      await page.waitForFunction(
        () => document.querySelector("#selection span")?.textContent === "B",
      );
      const selected = (await snapshot()) as typeof initial;
      expect(selected.selection.map((row) => row.text)).toEqual(["B", "B"]);
      expect(selected.selection[0]!.id).toBe(initial.selection[0]!.id);
      expect(selected.selection[1]!.id).not.toBe(initial.selection[1]!.id);

      await page.click("#update-notice");
      await page.waitForFunction(() => document.querySelector("h2") !== null);
      expect(((await snapshot()) as typeof initial).notice).toEqual(["H2:ported:true"]);

      await page.click("#update-title");
      await page.waitForFunction(() => document.title === "two");
      const rerun = (await snapshot()) as typeof initial;
      expect(rerun.titleWrites).toEqual(["one", "base", "two"]);

      await page.setViewportSize({ width: 900, height: 600 });
      await page.waitForFunction(() => document.querySelector("#settled")?.textContent === "900");
      expect(propsUpdated).toEqual(["two", "one"]);

      await page.evaluate(() =>
        (globalThis as unknown as { __solidGuide: { dispose(): void } }).__solidGuide.dispose(),
      );
      const disposed = (await snapshot()) as typeof initial;
      expect(disposed.titleWrites).toEqual(["one", "base", "two", "base"]);
      expect(disposed.resizeRemoves).toBe(1);
      expect(disposed.notice).toEqual([]);
      expect(disposed.failure).toBeNull();
      expect(pageErrors).toEqual([]);
    } finally {
      await browser?.close();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  }, 120_000);

  test("the minimal durable-setting example admits server package imports and derives", async () => {
    const blocks = SERVER_PROJECT_BLOCKS.filter((block) => block.code.includes("SiteTitle"));
    expect(blocks).toHaveLength(1);
    const files = splitFileEnvelope(blocks[0]!.code);
    expect(files.map((file) => file.path).sort()).toEqual([
      "src/operations.tsx",
      "src/routes/index.tsx",
      "src/server/site-title.ts",
    ]);
    expect(await filePagesInventory(files)).toEqual({
      diagnostics: [],
      pages: [["src/routes/index.tsx", "/"]],
    });
    const derived = await deriveProject([...files, ...FILE_PAGES_ROOT], {
      routing: FILE_PAGES,
      projectScope: "guidance",
      artifactPins: SERVER_GUIDANCE_ARTIFACT_PINS,
    });
    expect([
      ...derived.files
        .find((file) => file.path === "src/server/site-title.ts")!
        .module.entityNodes.keys(),
    ]).toEqual(["SiteTitle"]);
    const operations = derived.files.find((file) => file.path === "src/operations.tsx")!.module;
    expect([...operations.serverFunctionNodes.keys()]).toEqual([]);
    expect([...operations.serverTierFnNodes.keys()]).toEqual(["loadSiteTitle", "saveSiteTitle"]);
    expect(derived.serverOperations?.map((row) => row.callableId).sort()).toEqual([
      "src/operations.tsx#loadSiteTitle",
      "src/operations.tsx#saveSiteTitle",
    ]);
  });

  test("the users/tasks example derives nested reads, writes and a grouped count", async () => {
    const blocks = SERVER_PROJECT_BLOCKS.filter((block) =>
      block.code.includes("taskCountsByOwner"),
    );
    expect(blocks).toHaveLength(1);
    const derived = await deriveProject(splitFileEnvelope(blocks[0]!.code), {
      routing: undefined,
      artifactPins: SERVER_GUIDANCE_ARTIFACT_PINS,
    });
    expect(derived.serverOperations?.map((row) => row.callableId).sort()).toEqual([
      "src/team-operations.tsx#addOwnedTask",
      "src/team-operations.tsx#finishOwnedTask",
      "src/team-operations.tsx#listUsersWithOpenTasks",
      "src/team-operations.tsx#removeOwnedTask",
      "src/team-operations.tsx#taskCountsByOwner",
    ]);
  });

  test("the guarded-update example derives both writes", async () => {
    const blocks = SERVER_PROJECT_BLOCKS.filter((block) => block.code.includes("sellOne"));
    expect(blocks).toHaveLength(1);
    const derived = await deriveProject(splitFileEnvelope(blocks[0]!.code), {
      routing: undefined,
      artifactPins: SERVER_GUIDANCE_ARTIFACT_PINS,
    });
    const operations = derived.files.find(
      (file) => file.path === "src/order-operations.tsx",
    )!.module;
    expect([...operations.serverTierFnNodes.keys()].sort()).toEqual(["markPaid", "sellOne"]);
  });

  test("the production schema/ops split and record page admit server package imports and derive", async () => {
    const blocks = SERVER_PROJECT_BLOCKS.filter((block) =>
      /\bfunction completeTask\b|\baction\(addTask\)|\bfunction TaskPage\b/u.test(block.code),
    );
    expect(blocks).toHaveLength(3);
    const files = blocks.flatMap((block) => splitFileEnvelope(block.code));
    const paths = [
      "src/operations.tsx",
      "src/routes/index.tsx",
      "src/routes/tasks/[id].tsx",
      "src/server/task.ts",
    ];
    expect(files.map((file) => file.path).sort()).toEqual(paths);
    expect(await filePagesInventory(files)).toEqual({
      diagnostics: [],
      pages: [
        ["src/routes/index.tsx", "/"],
        ["src/routes/tasks/[id].tsx", "/tasks/:id"],
      ],
    });
    const derived = await deriveProject([...files, ...FILE_PAGES_ROOT], {
      routing: FILE_PAGES,
      projectScope: "guidance",
      artifactPins: SERVER_GUIDANCE_ARTIFACT_PINS,
    });
    expect(derived.files.map((file) => file.path).sort()).toEqual(
      [...paths, ...FILE_PAGES_ROOT.map((file) => file.path)].sort(),
    );
    expect([
      ...derived.files
        .find((file) => file.path === "src/server/task.ts")!
        .module.entityNodes.keys(),
    ]).toEqual(["Task"]);
    const operations = derived.files.find((file) => file.path === "src/operations.tsx")!.module;
    expect([...operations.serverFunctionNodes.keys()]).toEqual([]);
    expect([...operations.serverTierFnNodes.keys()]).toEqual([
      "listTasks",
      "getTask",
      "addTask",
      "completeTask",
      "removeTask",
    ]);
    expect(derived.serverOperations?.map((row) => row.callableId).sort()).toEqual([
      "src/operations.tsx#addTask",
      "src/operations.tsx#completeTask",
      "src/operations.tsx#getTask",
      "src/operations.tsx#listTasks",
      "src/operations.tsx#removeTask",
    ]);
  });

  test("the managed optimistic task example admits with server-generated identity", async () => {
    const blocks = SERVER_PROJECT_BLOCKS.filter((block) =>
      block.code.includes("function OptimisticTasks"),
    );
    expect(blocks).toHaveLength(1);
    const files = splitFileEnvelope(blocks[0]!.code);
    expect(files.map((file) => file.path).sort()).toEqual([
      "src/optimistic-operations.tsx",
      "src/routes/index.tsx",
      "src/server/optimistic-task.ts",
    ]);
    expect(await filePagesInventory(files)).toEqual({
      diagnostics: [],
      pages: [["src/routes/index.tsx", "/"]],
    });
    const derived = await deriveProject([...files, ...FILE_PAGES_ROOT], {
      routing: FILE_PAGES,
      projectScope: "guidance",
      artifactPins: SERVER_GUIDANCE_ARTIFACT_PINS,
    });
    expect(derived.serverOperations?.map((row) => row.callableId).sort()).toEqual([
      "src/optimistic-operations.tsx#createTask",
      "src/optimistic-operations.tsx#listTasks",
    ]);
  });

  test("the HTTP route handler example is a route file whose methods admit under both page modes", async () => {
    const blocks = SERVER_PROJECT_BLOCKS.filter((block) =>
      block.code.includes("// file: src/routes/api/notes/[id].ts"),
    );
    expect(blocks).toHaveLength(1);
    const files = splitFileEnvelope(blocks[0]!.code);
    for (const pages of ["explicit", "files"] as const) {
      const routing = { directory: "src/routes", pages };
      // File pages need their one Router root; the example teaches the handler file alone.
      const root =
        pages === "explicit"
          ? []
          : [
              {
                path: "src/router.ts",
                source:
                  'import { createRouter } from "@solidjs/router";\n' +
                  'import { fileRoutes } from "@solidjs/router/fs";\nimport { pageRoutes } from "virtual:file-routes";\n' +
                  "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });",
              },
            ];
      const project = await normalizeProjectModules([...files, ...root], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        ...normalizeOptionsForDerive(),
        routing,
        admitsVehicleSpecifier: () => true,
      });
      const modules = new Map(project.files.map((file) => [file.path, file.nf]));
      const facts = project.files.flatMap((file) => {
        const row = fileRouteModuleFactsV1(
          { moduleAt: (path: string) => modules.get(path) as never },
          routing,
          file.path,
          file.nf,
        );
        return row === undefined ? [] : [row];
      });
      const inventory = fileRouteInventoryV1({
        routing,
        modules: facts,
        reservedHostPath: () => undefined,
      });
      expect(inventory.diagnostics, pages).toEqual([]);
      expect(
        inventory.entries.map((entry) => [entry.file, entry.routePath, entry.roles.methods]),
        pages,
      ).toEqual([["src/routes/api/notes/[id].ts", "/api/notes/:id", ["GET", "PUT"]]]);
    }
    const derived = await deriveProject(files, {
      routing: { directory: "src/routes", pages: "explicit" },
      artifactPins: SERVER_GUIDANCE_ARTIFACT_PINS,
    });
    expect([
      ...derived.files
        .find((file) => file.path === "src/server/note.ts")!
        .module.entityNodes.keys(),
    ]).toEqual(["Note"]);
  });

  test("every normalization reject refuses with its pinned code and reason", async () => {
    const rejects = BLOCKS.filter((block) => block.tag === "tsx-reject");
    expect(rejects.map(identity).sort()).toEqual(
      [
        ...SERVED_EXPECTED_REJECTIONS.map(identity),
        ...SERVER_REJECTION_BLOCKS.map(identity),
      ].sort(),
    );
    for (const expected of SERVED_EXPECTED_REJECTIONS) {
      const block = rejects.find((candidate) => identity(candidate) === identity(expected))!;
      const r = await verdict(block.code);
      expect(r.ok, `${location(block)} must refuse at normalization`).toBe(false);
      expect(r.code, `${location(block)} refused with the wrong code`).toBe(expected.code);
      expect(r.message, `${location(block)} refused for the wrong reason`).toContain(
        expected.reason,
      );
    }
  });

  test("illustrative API fragments are explicitly tagged and confined to Solid guidance", () => {
    const sketches = BLOCKS.filter((block) => block.tag === "tsx-sketch");
    expect(sketches).toHaveLength(EXPECTED_TOPIC_COUNTS.solid["tsx-sketch"]);
    expect(new Set(sketches.map((sketch) => sketch.topic))).toEqual(new Set(["solid"]));
    expect(SERVER_GUIDANCE_BLOCKS.filter((block) => block.tag === "tsx-sketch")).toEqual([]);
  });

  test("the return annotation is NOT the vehicle discriminator — both forms admit", async () => {
    // Replaces an earlier discriminator pin. The topic's prose changed with the
    // rule: an awaiting body takes the suspending vehicle whether or not it
    // declares `Promise<T>`, because the annotation declares the contract and the
    // body decides the engine. Both arms must ADMIT, and the corpus must not
    // teach a discriminator the gate no longer applies.
    const body = `  "use server";\n  const meta = await Storage.metadata(doc.file);\n  return meta;\n`;

    const unannotated = await verdict(
      `// file: app/main.tsx\nimport { Storage } from "karst/storage";\nasync function readMeta(doc: { file: { ref: string } }) {\n${body}}\n`,
    );
    expect(unannotated.ok, `unannotated form must admit, got: ${unannotated.message}`).toBe(true);

    const annotated = await verdict(
      `// file: app/main.tsx\nimport { Storage } from "karst/storage";\nasync function readMeta(doc: { file: { ref: string } }): Promise<{ size: number }> {\n${body}}\n`,
    );
    expect(
      annotated.ok,
      `an annotated awaiting body must admit and route, not refuse, got: ${annotated.message}`,
    ).toBe(true);
  });
});
