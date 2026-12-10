#!/usr/bin/env node
/**
 * Visual editor measurement receipt, Stages 1, 2 and 3 (visual editor plan §4, §6 and §8 "Measure").
 *
 *   node tools/visual-editor-measure.mjs --receipt FILE [--runs 20] [--page small|heavy]
 *     [--catalog-writes N] [--cpu-profile NEW_DIR] [--stage all|12|3]
 *
 * Per page it writes a project to a temporary directory, serves it from checkout source
 * (`tools/karst-source.mjs start`, native ESM under tsx), and calls Helm's
 * `/__karst/application/*` routes on its browser gateway over loopback, as a page does. The
 * Structure view's model functions run in this process (native ESM under tsx) on the replies.
 * Synthetic: the page observation. There is no browser; `RuntimeObservationV1` is a fake that
 * reproduces the page's instances and matches from the fully expanded source tree, so the per-batch
 * recompute measures the model's cost, not the page's.
 *
 * `--runs` samples each route measurement (the model takes at least 100). `--page` runs one page;
 * `--catalog-writes N` keeps the first N heavy-page catalog writes. `--cpu-profile` writes
 * `<page>-gestures.<thread>.cpuprofile` per page and service thread (`main`, and `karst-authoring`
 * in `worker` boundary mode) during the gesture loops only, through its inspector. The service runs
 * the caller's `KARST_BOUNDARY_MODE`, else its default (`worker`), named in the receipt header. The
 * receipt file is overwritten.
 *
 * Stage 3 (moves, plan §7 and §8): keyboard move pairs end to saved, the check route, a synthetic
 * drag replay that counts check requests and facts reads under the plan's §7.5 rules (the rules are
 * implemented here; `structure-drag.ts` does not exist yet), and the in-process part of the
 * per-`pointermove` hit test. `--stage` picks the stages: `all` (default), `12` or `3`. `3` skips
 * the Stage 1 and 2 loops, so a Stage 3 receipt does not repeat them and does not replace the
 * hand-written findings of the Stage 1-2 receipt; its project still gets the setup writes.
 */
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { cpus, hostname, loadavg, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { register } from "tsx/esm/api";

import {
  REPOSITORY,
  SOURCE_CLI,
  inspect,
  inspectorProfiler,
  pause,
  reservePort,
} from "./work-counters/live-common.mjs";
import {
  CATALOG_WRITES,
  CONFIGURATION,
  HEAVY_APP,
  HEAVY_ROW,
  LIST_ITEMS,
  SMALL_APP,
  SMALL_CARD,
  TSCONFIG,
} from "./visual-editor-fixtures.mjs";

register();
const { authoredSiteRefKey, formatAuthoredSiteHandle } =
  await import("../packages/atlas/src/index.ts");
const { PROJECT_BROWSER_CLIENT_HEADER } =
  await import("../packages/browser-shell/src/project-browser-protocol.ts");
const { APPLICATION_PROJECTION_PATHS_V1, parseApplicationProjectionReplyV1 } =
  await import("../packages/helm/src/projection-protocol.ts");
const { indexProjectionGraph } = await import("../packages/helm/src/panel/projection-model.ts");
const { buildProjectionStructureV1 } =
  await import("../packages/helm/src/panel/projection-structure.ts");
const { joinProjectionStructureV1, projectionStructurePageV1 } =
  await import("../packages/helm/src/panel/projection-structure-page.ts");
const {
  projectionStructureBasesV1,
  refreshProjectionStructureSelectionV1,
  selectProjectionStructureRowV1,
} = await import("../packages/helm/src/panel/projection-structure-selection.ts");
const { planStructureMoveV1 } = await import("../packages/helm/src/panel/structure-move-plan.ts");
const { startStructureDragV1, structureDragHitV1, structureDragRowOfV1 } =
  await import("../packages/helm/src/panel/structure-drag.ts");
const { CATALOG_COMPONENT_ROOTS } = await import("../packages/helm/src/catalog-component-roots.ts");
const { read, graph, write, element, catalog, check } = APPLICATION_PROJECTION_PATHS_V1;

// ---------------------------------------------------------------------------------------------
// Pages

/**
 * `forItems`: items the page's `For` renders, for the synthetic observation. `edits`: the gesture's
 * element (tag in the node), set as text content. `facts`: element-facts targets.
 */
const pages = (catalogWrites) => [
  {
    id: "small",
    label: "Small page",
    note: "App (header, nav, a Show with a Card, a 3-item For of Cards, footer) and Card.",
    sources: { "src/app.tsx": SMALL_APP, "src/card.tsx": SMALL_CARD },
    catalog: false,
    forItems: 3,
    writes: [],
    edits: [{ label: "App h1 text", node: "decl:app#App", tag: "h1" }],
    facts: [
      { label: "App h1 (once)", node: "decl:app#App", tag: "h1" },
      { label: "App Card use (component)", node: "decl:app#App", tag: "Card" },
    ],
  },
  {
    id: "heavy",
    label: "Catalog-heavy page with a 100-row list",
    note: `App with a ${String(LIST_ITEMS)}-row \`<For each={rows()}>\` of \`<Row/>\`, plus two CRUD assemblies (clients with record page, tasks with record page), a MasterDetail assembly and two RecordList instances placed in App, all created through the write route from catalog blueprints.`,
    sources: { "src/app.tsx": HEAVY_APP, "src/row.tsx": HEAVY_ROW },
    catalog: true,
    forItems: LIST_ITEMS,
    writes: CATALOG_WRITES.slice(0, catalogWrites),
    edits: [
      { label: "App h1 text", node: "decl:app#App", tag: "h1" },
      {
        label: "Row button text (repeated 100x, scope all)",
        node: "decl:row#Row",
        tag: "button",
        scope: "all",
      },
    ],
    facts: [
      { label: "App h1 (once)", node: "decl:app#App", tag: "h1" },
      { label: "Row li (repeated, in a component)", node: "decl:row#Row", tag: "li" },
      { label: "Row use in the For (component)", node: "decl:app#App", tag: "Row" },
    ],
  },
];

const USAGE =
  "usage: node tools/visual-editor-measure.mjs --receipt FILE [--runs N] [--page small|heavy] [--catalog-writes N] [--cpu-profile NEW_DIR] [--stage all|12|3]";
function options(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    if (
      !["--receipt", "--runs", "--page", "--catalog-writes", "--cpu-profile", "--stage"].includes(
        argv[index],
      ) ||
      argv[index + 1] === undefined
    )
      throw new Error(USAGE);
    values.set(argv[index], argv[index + 1]);
  }
  const receipt = values.get("--receipt");
  if (receipt === undefined) throw new Error(USAGE);
  const runs = Number(values.get("--runs") ?? 20);
  const catalogWrites = Number(values.get("--catalog-writes") ?? CATALOG_WRITES.length);
  const page = values.get("--page");
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("--runs is a positive integer");
  if (
    !Number.isSafeInteger(catalogWrites) ||
    catalogWrites < 0 ||
    catalogWrites > CATALOG_WRITES.length
  )
    throw new Error(`--catalog-writes is 0 to ${String(CATALOG_WRITES.length)}`);
  if (page !== undefined && page !== "small" && page !== "heavy")
    throw new Error("--page is small or heavy");
  const stage = values.get("--stage") ?? "all";
  if (!["all", "12", "3"].includes(stage)) throw new Error("--stage is all, 12 or 3");
  const cpuProfile = values.get("--cpu-profile");
  if (cpuProfile !== undefined && existsSync(cpuProfile))
    throw new Error("--cpu-profile names a new directory");
  return {
    receipt: resolve(receipt),
    runs,
    modelRuns: Math.max(runs, 100),
    pages: pages(catalogWrites).filter((spec) => page === undefined || spec.id === page),
    cpuProfile: cpuProfile === undefined ? undefined : resolve(cpuProfile),
    stage12: stage !== "3",
    stage3: stage !== "12",
  };
}
const settings = options(process.argv.slice(2));
const RUNS = settings.runs;
const MODEL_RUNS = settings.modelRuns;

// ---------------------------------------------------------------------------------------------
// Statistics

/** Median and nearest-rank p95 of `values`; `first` is the first sample taken. */
function stat(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
  const middle =
    sorted.length % 2 === 1
      ? sorted[(sorted.length - 1) / 2]
      : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return {
    median: middle,
    p95: at(0.95),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    first: values[0],
    n: values.length,
  };
}
const f = (value) =>
  value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
const cells = (s) => `${f(s.median)} | ${f(s.p95)} | ${f(s.min)} | ${f(s.max)} | ${f(s.first)}`;
const TABLE_HEAD = [
  "| Measure | median ms | p95 ms | min ms | max ms | first ms |",
  "| --- | ---: | ---: | ---: | ---: | ---: |",
];
const row = (label, values) => `| ${label} | ${cells(stat(values))} |`;

// ---------------------------------------------------------------------------------------------
// The source service

async function until(label, probe, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await probe())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await pause(25);
  }
}

/** The service's boundary mode: the caller's, else the native service default. */
const BOUNDARY_MODE = process.env.KARST_BOUNDARY_MODE || "worker";

/** One `karst-source start` of `project`, its output in `log`; `profile` opens its inspector. */
async function startService(project, log, profile) {
  const port = await reservePort();
  const output = createWriteStream(log);
  const child = spawn(
    process.execPath,
    [...(profile ? ["--inspect=127.0.0.1:0"] : []), SOURCE_CLI, "start", "--port", String(port)],
    {
      cwd: project,
      env: { ...process.env, NO_COLOR: "1", KARST_BOUNDARY_MODE: BOUNDARY_MODE },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stdout.pipe(output, { end: false });
  child.stderr.pipe(output, { end: false });
  const logText = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  // A long project path moves the socket to a short runtime directory; the service prints it.
  const controlPath = () =>
    /^control: (\S+)$/mu.exec(logText())?.[1] ?? join(project, ".karst/sockets/control.sock");
  const status = async () => {
    if (child.exitCode !== null)
      throw new Error(`the source service exited (${String(child.exitCode)}); see ${log}`);
    return inspect(controlPath());
  };
  return {
    base: `http://127.0.0.1:${String(port)}/`,
    status,
    log: logText,
    async stop() {
      if (child.exitCode === null) {
        child.kill("SIGINT");
        await Promise.race([new Promise((done) => child.once("exit", done)), pause(30_000)]);
        if (child.exitCode === null) child.kill("SIGKILL");
      }
      await new Promise((done) => output.end(done));
    },
  };
}

/** The served accepted head on the folder writer: a save's background delivery does not overlap the next sample. */
async function settle(service, timeoutMs) {
  await until(
    "the accepted head to be served",
    async () => {
      const s = await service.status();
      return (
        s?.bindingMode === "filesystem-writer" &&
        s.delivery.kind === "served" &&
        s.session.kind === "accepted" &&
        s.delivery.acceptedHead.seq === s.session.head.seq
      );
    },
    timeoutMs,
  );
  // A short quiet period after the delivery; untimed.
  await pause(150);
}

async function bootstrapClient(base) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const html = await (await fetch(base)).text();
      const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
      if (payload === undefined) throw new Error("project bootstrap is absent");
      return JSON.parse(payload).browserClientId;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await pause(100);
    }
  }
}

async function routesOf(base) {
  const clientId = await bootstrapClient(base);
  return {
    async post(path, body) {
      const start = performance.now();
      const response = await fetch(new URL(path, base), {
        method: "POST",
        body: JSON.stringify(body),
        headers: {
          origin: new URL(base).origin,
          "content-type": "application/json",
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
        },
      });
      const text = await response.text();
      const value = parseApplicationProjectionReplyV1(path, JSON.parse(text));
      return {
        ms: performance.now() - start,
        status: response.status,
        bytes: Buffer.byteLength(text),
        body: value,
      };
    },
  };
}

/** A node's drill-down read to its last page, as the store's `readFully` does. */
async function readNodeFully(routes, node) {
  let merged;
  let request = { node, elements: true, values: true, locals: true, fills: true };
  let ms = 0,
    requests = 0,
    bytes = 0,
    basis;
  for (;;) {
    const reply = await routes.post(read, { request });
    ms += reply.ms;
    requests += 1;
    bytes += reply.bytes;
    if (
      reply.status !== 200 ||
      reply.body.outcome !== "read" ||
      reply.body.result.outcome !== "read"
    )
      throw new Error(`read ${node}: ${JSON.stringify(reply.body).slice(0, 400)}`);
    basis = reply.body.basis;
    const page = reply.body.result;
    if (merged === undefined) merged = page;
    else {
      const { continuation: _done, ...prior } = merged;
      merged = {
        ...prior,
        edges: [...prior.edges, ...page.edges],
        ...(prior.elements === undefined && page.elements === undefined
          ? {}
          : { elements: [...(prior.elements ?? []), ...(page.elements ?? [])] }),
        ...(prior.values === undefined && page.values === undefined
          ? {}
          : { values: [...(prior.values ?? []), ...(page.values ?? [])] }),
        ...(prior.locals === undefined && page.locals === undefined
          ? {}
          : { locals: [...(prior.locals ?? []), ...(page.locals ?? [])] }),
        ...(page.continuation === undefined ? {} : { continuation: page.continuation }),
      };
    }
    if (page.continuation === undefined) break;
    request = page.continuation;
  }
  return { detail: { phase: "ready", detail: merged, more: "idle" }, ms, requests, bytes, basis };
}

async function readGraph(routes) {
  const reply = await routes.post(graph, {});
  if (reply.status !== 200 || reply.body.outcome !== "graph")
    throw new Error(`graph: ${JSON.stringify(reply.body).slice(0, 400)}`);
  return {
    ms: reply.ms,
    bytes: reply.bytes,
    basis: reply.body.basis,
    graph: reply.body.graph,
    index: indexProjectionGraph(reply.body.graph),
  };
}

// ---------------------------------------------------------------------------------------------
// Stage 1: structure open

/**
 * The drill-down reads of `root` to completion and the tree build over them, with rows collapsed or
 * every use expanded. `readMs` is the wall time of the read rounds (concurrent reads of one round
 * count once), `buildMs` the model's build calls.
 */
async function openStructure(routes, index, root, mode) {
  const details = new Map();
  const expanded = new Set();
  let readMs = 0,
    buildMs = 0,
    requests = 0,
    bytes = 0,
    rounds = 0;
  const wall0 = performance.now();
  for (let guard = 0; guard < 200; guard += 1) {
    const b0 = performance.now();
    let built = buildProjectionStructureV1({
      index,
      roots: [root],
      read: (node) => details.get(node),
      expanded,
    });
    buildMs += performance.now() - b0;
    if (built.needs.length === 0 && mode === "all-expanded") {
      const collapsed = [...built.rows.values()]
        .filter((r) => r.expansion?.state === "collapsed")
        .map((r) => r.key);
      if (collapsed.length > 0) {
        for (const key of collapsed) expanded.add(key);
        const b1 = performance.now();
        built = buildProjectionStructureV1({
          index,
          roots: [root],
          read: (node) => details.get(node),
          expanded,
        });
        buildMs += performance.now() - b1;
      }
    }
    if (built.needs.length === 0) {
      return {
        readMs,
        buildMs,
        totalMs: performance.now() - wall0,
        requests,
        bytes,
        rounds,
        nodes: details.size,
        structure: built,
        details,
      };
    }
    const r0 = performance.now();
    const answers = await Promise.all(built.needs.map((node) => readNodeFully(routes, node)));
    readMs += performance.now() - r0;
    rounds += 1;
    built.needs.forEach((node, at) => {
      details.set(node, answers[at].detail);
      requests += answers[at].requests;
      bytes += answers[at].bytes;
    });
  }
  throw new Error("the structure did not settle");
}

// ---------------------------------------------------------------------------------------------
// Stage 1: the synthetic observation

class FakeNode {
  constructor(parent, excluded = false) {
    this.parent = parent;
    this.excluded = excluded;
  }
  /** `Element.closest(PICK_EXCLUDED_ROOTS)`: only Helm's own overlay stand-in is inside an excluded root. */
  closest() {
    return this.excluded ? this : null;
  }
}
const fakeContains = (outer, inner) => {
  for (let at = inner.parent; at !== null; at = at.parent) if (at === outer) return true;
  return false;
};

/**
 * The page a fully expanded tree would run: every `For` renders `forItems` copies of its subtree,
 * every other row once, each component use mounts an instance of its definition (a package use
 * renders one placeholder node). `instances()` and `matches()` answer from prebuilt tables.
 */
function fakePage(index, expanded, root, forItems) {
  const accepted =
    index.graph.basis.kind === "project" ? index.graph.basis.snapshot.accepted : undefined;
  if (accepted === undefined) throw new Error("the graph has no project basis");
  const versionId = `b3:${"1".repeat(64)}`,
    clientImageId = `b3:${"2".repeat(64)}`;
  const basis = { kind: "project", versionId, clientImageId };
  const served = {
    selector: {
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    },
    versionId,
    clientImageId,
    promotionCursor: { epoch: "epoch", seq: 1 },
  };
  const mounted = [];
  const table = new Map();
  /** What `resolve(node)` answers for the page's DOM stand-ins (the hit test of Stage 3). */
  const resolutions = new Map();
  let matchCount = 0,
    domCount = 0;
  const record = (kind, site, match) => {
    const key = `${kind}\0${authoredSiteRefKey(site)}`;
    const list = table.get(key);
    if (list === undefined) table.set(key, [match]);
    else list.push(match);
    matchCount += 1;
  };
  const dom = (parent) => {
    domCount += 1;
    return new FakeNode(parent);
  };
  const own = expanded.trees[0];
  if (own?.phase !== "ready") throw new Error("the tree is not ready");
  const declaration = {
    scope: "module",
    modulePath: index.graph.modules[root.slice("decl:".length, root.lastIndexOf("#"))],
    localName: root.slice(root.lastIndexOf("#") + 1),
  };
  const rootInstance = { id: "root" };
  mounted.push({
    instance: rootInstance,
    parent: null,
    component: { basis, declaration },
    uses: { links: [], end: null },
  });
  const walk = (rows, instance, links, parent) => {
    const roots = [];
    for (const r of rows) {
      const head = r.site.head;
      const copies = head.kind === "control-flow" && head.binding === "For" ? forItems : 1;
      for (let copy = 0; copy < copies; copy += 1) {
        if (head.kind === "intrinsic") {
          const node = dom(parent);
          resolutions.set(node, {
            kind: "exact",
            occurrence: { kind: "intrinsic", basis, site: r.site.address.ref },
            instance,
            uses: { links, end: null },
          });
          walk(r.children, instance, links, node);
          record("intrinsic", r.site.address.ref, { instance, roots: [node] });
          roots.push(node);
        } else if (head.kind === "component" || head.kind === "lexical") {
          const expansion = r.expansion;
          if (expansion?.state === "expanded") {
            const child = { id: `${String(mounted.length)}` };
            const childLinks = [
              { kind: "component-use", basis, site: r.site.address.ref },
              ...links,
            ];
            mounted.push({
              instance: child,
              parent: instance,
              component: { basis, declaration: expansion.definition.declaration },
              uses: { links: childLinks, end: null },
            });
            const out = walk(expansion.rows, child, childLinks, parent);
            walk(r.children, instance, links, parent);
            record("component-use", r.site.address.ref, { instance, roots: out });
            roots.push(...out);
          } else {
            const node = dom(parent);
            resolutions.set(node, {
              kind: "exact",
              occurrence: { kind: "component-use", basis, site: r.site.address.ref },
              instance,
              uses: { links, end: null },
            });
            walk(r.children, instance, links, parent);
            record("component-use", r.site.address.ref, { instance, roots: [node] });
            roots.push(node);
          }
        } else {
          roots.push(...walk(r.children, instance, links, parent));
        }
      }
    }
    return roots;
  };
  for (const group of own.groups) if (group.own) walk(group.rows, rootInstance, [], null);
  const observation = {
    tracking: true,
    bases: () => [basis],
    instances: () => mounted,
    matches: (occurrence) =>
      table.get(`${occurrence.kind}\0${authoredSiteRefKey(occurrence.site)}`) ?? [],
    resolve: (node) =>
      resolutions.get(node) ?? { kind: "unavailable", reason: "unregistered-node" },
  };
  return {
    observation,
    served,
    resolutions,
    instances: mounted.length,
    matches: matchCount,
    dom: domCount,
  };
}

/** One observation batch's recompute (D9) on `structure`, sampled `MODEL_RUNS` times. */
function measureBatch(index, structure, page, root) {
  const input = {
    graph: index.graph,
    served: page.served,
    observation: page.observation,
    contains: fakeContains,
  };
  const context = {
    index,
    read: () => undefined,
    roots: [root],
    served: page.served,
    observation: page.observation,
    contains: fakeContains,
  };
  // The selected row is the occurrence with the most renderings, with its first rendering clicked.
  const joins = joinProjectionStructureV1(projectionStructurePageV1(input), structure);
  let best;
  for (const [key, join] of joins) {
    if (join.kind === "occurrence" && join.renderings.length > (best?.renderings ?? 0))
      best = { key, renderings: join.renderings.length, roots: join.renderings[0].roots };
  }
  if (best === undefined) throw new Error("no row joined a rendering");
  const target = structure.rows.get(best.key);
  const state = { ...selectProjectionStructureRowV1(target, projectionStructureBasesV1(context)) };
  const selected = { ...state, selection: { ...state.selection, rendered: best.roots } };
  const pageMs = [],
    joinMs = [],
    refreshMs = [],
    totalMs = [];
  for (let run = 0; run < MODEL_RUNS; run += 1) {
    const t0 = performance.now();
    const batchPage = projectionStructurePageV1(input);
    const t1 = performance.now();
    const joined = joinProjectionStructureV1(batchPage, structure);
    const t2 = performance.now();
    const next = refreshProjectionStructureSelectionV1(selected, context);
    const t3 = performance.now();
    if (joined.size !== structure.rows.size || next.selection?.rendered === null)
      throw new Error("the recompute did not join every row or kept no rendering");
    pageMs.push(t1 - t0);
    joinMs.push(t2 - t1);
    refreshMs.push(t3 - t2);
    totalMs.push(t3 - t0);
  }
  return {
    rows: structure.rows.size,
    joined: joins.size,
    selectedRenderings: best.renderings,
    page: pageMs,
    join: joinMs,
    refresh: refreshMs,
    total: totalMs,
  };
}

// ---------------------------------------------------------------------------------------------
// Stage 3: moves (plan §7 and §8 "Measure")

const diagnosticCodes = (body) =>
  Array.isArray(body.diagnostics) ? body.diagnostics.map((item) => item.code).join(",") : "";

/** A short name for a tree row: its tag, component or control-flow binding. */
function rowName(row) {
  const head = row.site.head;
  if (head.kind === "intrinsic") return head.tag;
  if (head.kind === "component") return head.binding.localName;
  if (head.kind === "control-flow") return head.binding;
  return head.kind;
}

/** The rows of the declaration's own groups (no expansion), in build order. */
const ownRowsOf = (structure) => [...structure.rows.values()].filter((r) => r.chain.length === 0);

/**
 * Element facts per row for one tree (one basis), read through the element route as Helm reads
 * them when a row becomes a candidate. `reads` counts the requests made.
 */
function factsStore(routes, structure) {
  const cache = new Map();
  const store = {
    reads: 0,
    lookup: (row) => cache.get(row.key) ?? { state: "unread" },
    has: (key) => cache.has(key),
    async read(key) {
      store.reads += 1;
      const reply = await routes.post(element, { address: structure.rows.get(key).site.address });
      cache.set(
        key,
        reply.status === 200 && reply.body.outcome === "element"
          ? { state: "read", facts: reply.body.element }
          : { state: "failed", message: diagnosticCodes(reply.body) || `status ${reply.status}` },
      );
    },
  };
  return store;
}

/** The planner's answer for `source` and `intent`, reading the facts it asks for first (untimed). */
async function planReading(structure, store, source, intent) {
  for (let guard = 0; guard < 8; guard += 1) {
    const plan = planStructureMoveV1({
      source,
      intent,
      rows: structure.rows,
      facts: store.lookup,
      catalogRoots: CATALOG_COMPONENT_ROOTS,
    });
    if (plan.kind !== "checking") return plan;
    await Promise.all(plan.rows.map((key) => store.read(key)));
  }
  throw new Error("the planner kept asking for facts");
}

/** A graph read and the first-rows tree built at its basis. */
async function treeAtHead(routes, root) {
  const g = await readGraph(routes);
  const open = await openStructure(routes, g.index, root, "first-rows");
  return { g, open, structure: open.structure, store: factsStore(routes, open.structure) };
}

/**
 * Move `row` by `forward`, then by `back`, alternately, `RUNS` times; each sample is one move: the
 * write to its saved reply, then the graph and the first-rows tree at the saved basis (the store's
 * re-read). Returns the samples and the row's place after the last move. The row is found again
 * through the reply's `moved` address, as Helm does. A planner or save that does not go as the
 * first one did ends the pair early and says why in `stopped`.
 */
async function movePair(service, routes, send, root, state, row, forward, back) {
  const out = { write: [], graph: [], tree: [], total: [], treeRequests: 0, treeBytes: 0 };
  let writeBytes = 0;
  let stopped;
  let at = row;
  const count = RUNS % 2 === 0 ? RUNS : RUNS + 1; // an odd count ends one move away from the start
  for (let run = 0; run < count; run += 1) {
    const intent = { kind: run % 2 === 0 ? forward : back };
    const plan = await planReading(state.structure, state.store, at, intent);
    if (plan.kind !== "move") {
      stopped = `${intent.kind} at move ${String(run)}: ${plan.kind}${plan.reason === undefined ? "" : ` (${plan.reason})`}`;
      break;
    }
    await settle(service);
    const saved = await send([plan.operation], state.g.basis);
    const entry = saved.body.application.entries[0];
    if (entry?.outcome !== "changed" || entry.moved === undefined) {
      stopped = `${intent.kind} at move ${String(run)}: write ${entry?.outcome ?? "had no entry"}${entry?.moved === undefined ? ", no moved address" : ""}`;
      break;
    }
    const reread = await routes.post(graph, {});
    const index = indexProjectionGraph(reread.body.graph);
    const open = await openStructure(routes, index, root, "first-rows");
    const movedKey = authoredSiteRefKey(entry.moved.address.ref);
    state = {
      g: { ...state.g, basis: reread.body.basis, graph: reread.body.graph, index },
      open,
      structure: open.structure,
      store: factsStore(routes, open.structure),
    };
    const next = ownRowsOf(open.structure).find((candidate) => candidate.siteKey === movedKey);
    if (run < RUNS) {
      out.write.push(saved.ms);
      out.graph.push(reread.ms);
      out.tree.push(open.totalMs);
      out.total.push(saved.ms + reread.ms + open.totalMs);
      out.treeRequests = open.requests;
      out.treeBytes = open.bytes;
      writeBytes = saved.bytes;
    }
    if (next === undefined) {
      stopped = `moved row not found in the tree after move ${String(run)}`;
      break;
    }
    at = next;
  }
  return { ...out, writeBytes, stopped, state, row: at };
}

const planName = (plan) =>
  plan.kind === "not-offered" ? `not-offered: ${plan.reason}` : plan.kind;
const tally = (names) => names.reduce((m, name) => m.set(name, (m.get(name) ?? 0) + 1), new Map());

/** `count` items of `list`, evenly spread from its first. */
function spread(list, count) {
  if (list.length <= count) return list;
  return Array.from({ length: count }, (_, at) => list[Math.floor((at * list.length) / count)]);
}

/** The verdict's second part of a check reply. */
const verdictOf = (reply) =>
  reply.status === 200 && reply.body.outcome === "ok"
    ? "ok"
    : `refused ${diagnosticCodes(reply.body)}`.trim();

/**
 * One synthetic drag over the tree through Helm's drag module (`startStructureDragV1`): pointer
 * moves arrive every `intervalMs`, each hovering a candidate; the driver does what the module's
 * steps ask, as the view will: one check request per `check` (real, at the head basis), one
 * element-facts read per row a hovered candidate's plan waits for (real; the session's part),
 * `context()` when facts arrive, `reply()` when a check answers. The check counts are the module's
 * (`counts()`); facts reads are the driver's own.
 */
async function replayDrag({ routes, structure, source, hovers, sequence, basis, intervalMs }) {
  const rows = structure.rows;
  const facts = new Map();
  let busy = 0;
  let sent = 0,
    read = 0;
  const planner = (intent) =>
    planStructureMoveV1({
      source,
      intent,
      rows,
      facts: (row) => facts.get(row.key) ?? { state: "unread" },
      catalogRoots: CATALOG_COMPONENT_ROOTS,
    });
  const readFacts = (key) => {
    read += 1;
    busy += 1;
    return routes
      .post(element, { address: rows.get(key).site.address })
      .then((reply) =>
        facts.set(
          key,
          reply.status === 200 && reply.body.outcome === "element"
            ? { state: "read", facts: reply.body.element }
            : { state: "failed", message: diagnosticCodes(reply.body) },
        ),
      )
      .catch((error) => facts.set(key, { state: "failed", message: String(error) }))
      .finally(() => {
        busy -= 1;
      });
  };
  // A drag starts once the source's facts are read.
  await readFacts(source.key);
  const context = { blocked: null, owner: 1, basis, graph: "g" };
  /** Rows whose facts a hovered candidate's plan waited for, read once per drag (as the session does). */
  const requested = new Set();
  const started = startStructureDragV1({
    source,
    selected: source.key,
    context,
    plan: planner,
  });
  if (started.kind !== "started") throw new Error(`the drag did not start: ${started.reason}`);
  const drag = started.drag;
  const apply = (step) => {
    if (step.check !== null) {
      const request = step.check;
      sent += 1;
      busy += 1;
      routes
        .post(check, request)
        .then((reply) =>
          reply.status === 200 && reply.body.outcome === "ok"
            ? { kind: "served", value: reply.body }
            : reply.body.outcome === "refused"
              ? { kind: "refused", diagnostics: reply.body.diagnostics }
              : { kind: "unknown", message: `status ${String(reply.status)}` },
        )
        .then((reply) => apply(drag.reply(request, reply)))
        .finally(() => {
          busy -= 1;
        });
    }
  };
  /** The session's part: read what the candidate's plan waits for, then plan it again. */
  const readFor = (intent) => {
    const plan = planner(intent);
    if (plan.kind !== "checking") return;
    for (const key of plan.rows) {
      if (requested.has(key)) continue;
      requested.add(key);
      void readFacts(key).then(() => apply(drag.context(context)));
    }
  };
  for (const at of sequence) {
    const hover = hovers[at];
    readFor(hover.intent);
    apply(drag.hover({ destination: hover.intent.destination, position: hover.intent.position }));
    await pause(intervalMs);
  }
  const last = performance.now();
  while (busy > 0) await pause(1);
  const counts = drag.counts();
  if (counts.checks !== sent)
    throw new Error("the drag's check count differs from the requests sent");
  return {
    ...counts,
    factsReads: requested.size,
    factsReadRequests: read,
    idleMs: performance.now() - last,
  };
}

/**
 * Sixty pointer moves over eight distinct candidates with repeats: each candidate for four moves in
 * order, then seven revisits of four moves each.
 */
const DRAG_SEQUENCE = [...[0, 1, 2, 3, 4, 5, 6, 7], ...[3, 1, 6, 0, 5, 2, 4]].flatMap(
  (candidate) => [candidate, candidate, candidate, candidate],
);
const DRAG_INTERVAL_MS = 16;

/**
 * The in-process part of a pointermove's hit test on the synthetic page: `structureDragHitV1` over
 * a stand-in `elementsFromPoint` list (the hit element and its ancestors; Helm's capture overlay is
 * 0×0 and never in the list), the observation's `resolve` on each, and the row lookup
 * `structureDragRowOfV1` builds once per join batch.
 */
function measureHitTest(index, structure, fake) {
  const joins = joinProjectionStructureV1(
    projectionStructurePageV1({
      graph: index.graph,
      served: fake.served,
      observation: fake.observation,
      contains: fakeContains,
    }),
    structure,
  );
  const rowOf = structureDragRowOfV1(joins, structure.rows);
  const buildMs = [];
  for (let run = 0; run < MODEL_RUNS; run += 1) {
    const t0 = performance.now();
    structureDragRowOfV1(joins, structure.rows);
    buildMs.push(performance.now() - t0);
  }
  const nodes = [...fake.resolutions.keys()];
  const sampled = spread(nodes, 200);
  const stack = (node) => {
    const list = [];
    for (let at = node; at !== null; at = at.parent) list.push(at);
    return list;
  };
  const resolve = (hit) => fake.observation.resolve(hit);
  const hitMs = [],
    resolveMs = [];
  const outcomes = new Map();
  const passes = Math.max(5, Math.ceil(MODEL_RUNS / 20));
  for (let pass = 0; pass < passes; pass += 1) {
    for (const node of sampled) {
      const elements = stack(node);
      const t0 = performance.now();
      const hit = structureDragHitV1({ elements, resolve, rowOf });
      const t1 = performance.now();
      for (const candidate of elements) if (resolve(candidate).kind === "exact") break;
      const t2 = performance.now();
      const label = hit.kind === "row" ? "row" : `none (${hit.reason})`;
      outcomes.set(label, (outcomes.get(label) ?? 0) + 1);
      hitMs.push(t1 - t0);
      resolveMs.push(t2 - t1);
    }
  }
  return {
    nodes: nodes.length,
    sampled: sampled.length,
    passes,
    calls: sampled.length * passes,
    outcomes: [...outcomes],
    rows: structure.rows.size,
    build: buildMs,
    hit: hitMs,
    resolve: resolveMs,
  };
}

async function measureMoves(service, routes, send, root) {
  const out = { notes: [] };
  await settle(service);
  let state = await treeAtHead(routes, root);
  const rows0 = ownRowsOf(state.structure);
  out.fixture = {
    rows: state.structure.rows.size,
    ownRows: rows0.length,
    nodes: state.open.nodes,
    requests: state.open.requests,
    bytes: state.open.bytes,
  };

  // Keyboard: up/down pairs within a parent, on the first two rows the planner offers a move for.
  out.keyboard = [];
  const picked = [];
  for (const candidate of rows0) {
    if (picked.length >= 2) break;
    if (candidate.site.head.kind === "fragment") continue;
    for (const direction of [
      ["up", "down"],
      ["down", "up"],
    ]) {
      const plan = await planReading(state.structure, state.store, candidate, {
        kind: direction[0],
      });
      if (plan.kind === "move") {
        picked.push({ row: candidate, direction });
        break;
      }
    }
  }
  if (picked.length === 0) out.notes.push("No row had an offered up or down move.");
  for (const item of picked) {
    const tag = rowName(item.row);
    const row =
      ownRowsOf(state.structure).find((candidate) => candidate.siteKey === item.row.siteKey) ??
      item.row;
    const done = await movePair(
      service,
      routes,
      send,
      root,
      state,
      row,
      item.direction[0],
      item.direction[1],
    );
    state = done.state;
    out.keyboard.push({
      label: `${tag} ${item.direction[0]} / ${item.direction[1]}`,
      ...done,
      state: undefined,
      row: undefined,
    });
  }

  // Cross-parent: into the previous sibling and out again, on the first row the planner offers.
  state = await treeAtHead(routes, root);
  await settle(service);
  let crossRow;
  for (const candidate of ownRowsOf(state.structure)) {
    if (candidate.site.head.kind === "fragment") continue;
    const plan = await planReading(state.structure, state.store, candidate, { kind: "into" });
    if (plan.kind === "move") {
      crossRow = candidate;
      break;
    }
  }
  if (crossRow === undefined) {
    out.cross = undefined;
    out.notes.push(
      "No row had an offered `into` move on this fixture, so no cross-parent pair was measured.",
    );
  } else {
    const done = await movePair(service, routes, send, root, state, crossRow, "into", "out");
    state = done.state;
    out.cross = {
      label: `${rowName(crossRow)} into previous sibling / out`,
      ...done,
      state: undefined,
      row: undefined,
    };
  }

  // The tree at the head the check and drag measurements run at.
  await settle(service);
  state = await treeAtHead(routes, root);
  const rows = ownRowsOf(state.structure);
  const basis = state.g.basis;
  // The source: the cross-parent row if there was one, else the first keyboard row, else any row.
  const wanted = out.cross !== undefined ? crossRow : picked[0]?.row;
  const source =
    (wanted === undefined ? undefined : rows.find((row) => row.siteKey === wanted.siteKey)) ??
    rows.find((row) => row.site.head.kind === "intrinsic" && row.parent !== null) ??
    rows[0];
  out.source = rowName(source);

  // The pool: every destination row with the four positions; the planner decides which are offered.
  const pool = [];
  const poolFacts0 = state.store.reads;
  for (const destination of rows) {
    for (const position of ["first", "last", "before", "after"]) {
      const intent = { kind: "to", destination, position };
      const plan = await planReading(state.structure, state.store, source, intent);
      pool.push({
        label: `${position} ${rowName(destination)}`,
        intent,
        plan,
      });
    }
  }
  const offered = pool.filter((item) => item.plan.kind === "move");
  const refusedByPlanner = pool.filter((item) => item.plan.kind !== "move");
  out.pool = {
    size: pool.length,
    offered: offered.length,
    refusedByPlanner: refusedByPlanner.length,
    kinds: [...tally(pool.map((item) => planName(item.plan)))],
    factsReads: state.store.reads - poolFacts0,
  };

  // Planner cost per candidate with every fact warm.
  const plannerMs = [];
  for (let run = 0; run < MODEL_RUNS; run += 1) {
    for (const item of spread(pool, 16)) {
      const t0 = performance.now();
      planStructureMoveV1({
        source,
        intent: item.intent,
        rows: state.structure.rows,
        facts: state.store.lookup,
        catalogRoots: CATALOG_COMPONENT_ROOTS,
      });
      plannerMs.push(performance.now() - t0);
    }
  }
  out.planner = plannerMs;

  // The check route: a fixed list of offered candidates, each checked RUNS times.
  const checked = spread(offered, 8);
  out.check = [];
  for (const item of checked) {
    const ms = [];
    let bytes = 0,
      verdict = "";
    for (let run = 0; run < RUNS; run += 1) {
      const reply = await routes.post(check, { basis, operation: item.plan.operation });
      ms.push(reply.ms);
      bytes = reply.bytes;
      verdict = verdictOf(reply);
    }
    out.check.push({ label: `${out.source}: ${item.label}`, ms, bytes, verdict });
  }

  // One refused candidate, timed apart: a capture refusal if a row inside a `For` callback can leave it.
  const inFor = (row) => {
    for (
      let at = row.parent === null ? undefined : state.structure.rows.get(row.parent);
      at !== undefined;
      at = at.parent === null ? undefined : state.structure.rows.get(at.parent)
    )
      if (at.site.head.kind === "control-flow" && at.site.head.binding === "For") return true;
    return false;
  };
  const handle = (row) => formatAuthoredSiteHandle(row.site.address);
  const top = rows.find((row) => row.parent === null && row.site.head.kind === "intrinsic");
  const attempts = [];
  if (top !== undefined)
    for (const row of rows.filter(inFor).slice(0, 4))
      attempts.push({
        label: `${rowName(row)} (inside a \`For\` callback) to the end of ${rowName(top)}`,
        operation: {
          kind: "jsx.move",
          target: handle(row),
          parent: handle(top),
          placement: { kind: "last" },
          scope: "all",
        },
      });
  const child = rows.find(
    (row) => row.children.length > 0 && row.site.head.kind === "intrinsic" && row.parent !== null,
  );
  if (child !== undefined)
    attempts.push({
      label: `${rowName(child)} into its own child ${rowName(child.children[0])}`,
      operation: {
        kind: "jsx.move",
        target: handle(child),
        parent: handle(child.children[0]),
        placement: { kind: "last" },
      },
    });
  out.refused = undefined;
  for (const attempt of attempts) {
    const probe = await routes.post(check, { basis, operation: attempt.operation });
    if (probe.status === 200) continue;
    const ms = [probe.ms];
    for (let run = 1; run < RUNS; run += 1)
      ms.push((await routes.post(check, { basis, operation: attempt.operation })).ms);
    out.refused = {
      label: attempt.label,
      ms,
      status: probe.status,
      codes: diagnosticCodes(probe.body),
      bytes: probe.bytes,
    };
    break;
  }
  if (out.refused === undefined)
    out.notes.push("No candidate tried was refused by the check route, so no refusal was timed.");

  // Drag replay: eight distinct hovered candidates (six the planner offers, two it does not).
  const hovers = [];
  const offeredPick = spread(offered, 6);
  const otherPick = spread(refusedByPlanner, 2);
  const mix = [
    offeredPick[0],
    offeredPick[1],
    otherPick[0],
    offeredPick[2],
    offeredPick[3],
    otherPick[1],
    offeredPick[4],
    offeredPick[5],
  ];
  for (const item of mix) if (item !== undefined) hovers.push(item);
  const sequence = DRAG_SEQUENCE.filter((at) => at < hovers.length);
  const offeredMoves = sequence.filter((at) => hovers[at].plan.kind === "move").length;
  out.drag = {
    hovers: hovers.map(
      (item) =>
        `${item.label} (${item.plan.kind === "move" ? "offered" : item.plan.kind === "not-offered" ? `not offered: ${item.plan.reason}` : item.plan.kind})`,
    ),
    distinct: hovers.length,
    offered: hovers.filter((item) => item.plan.kind === "move").length,
    moves: sequence.length,
    offeredMoves,
    intervalMs: DRAG_INTERVAL_MS,
  };
  const replays = [];
  for (let run = 0; run < RUNS; run += 1)
    replays.push(
      await replayDrag({
        routes,
        structure: state.structure,
        source,
        hovers,
        sequence,
        basis,
        intervalMs: DRAG_INTERVAL_MS,
      }),
    );
  out.drag.replays = replays;
  return out;
}

// ---------------------------------------------------------------------------------------------
// One page

const REQUEST_IDS = { n: 0 };
const sourceDigests = new Set();

async function measurePage(spec) {
  const work = await mkdtemp(join(tmpdir(), "karst-ve-"));
  const project = join(work, "project");
  await mkdir(join(project, "src"), { recursive: true });
  await writeFile(
    join(project, "karst.config.json"),
    `${JSON.stringify(CONFIGURATION, null, 2)}\n`,
  );
  await writeFile(join(project, "tsconfig.json"), `${JSON.stringify(TSCONFIG, null, 2)}\n`);
  for (const [path, source] of Object.entries(spec.sources))
    await writeFile(join(project, path), source);
  const service = await startService(
    project,
    join(work, "service.log"),
    settings.cpuProfile !== undefined,
  );
  let failed = true;
  try {
    // The first start of a checkout builds the source runtime.
    await settle(service, 900_000);
    const digest = /^source: checkout=\S+ source=(\S+)$/mu.exec(service.log())?.[1];
    if (digest !== undefined) sourceDigests.add(digest);
    const routes = await routesOf(service.base);
    const send = async (operations, basis) => {
      const reply = await routes.post(write, {
        requestId: `ve-measure-${String(++REQUEST_IDS.n)}`,
        basis,
        operations,
      });
      if (reply.status !== 200 || reply.body.outcome !== "saved")
        throw new Error(`write: ${JSON.stringify(reply.body).slice(0, 800)}`);
      return reply;
    };

    // Setup: the catalog writes of the page, each one revision.
    for (const operations of spec.writes) {
      const g = await readGraph(routes);
      await send(operations, g.basis);
      await settle(service);
    }

    const root = "decl:app#App";
    // Stages 1 and 2 (skipped by `--stage 3`).
    let s12;
    let snapshot;
    if (settings.stage12) {
      // Stage 1: the first graph and open since the last revision, then repeats.
      const firstGraph = await readGraph(routes);
      const graphWarm = [];
      for (let run = 0; run < RUNS; run += 1) graphWarm.push((await readGraph(routes)).ms);
      const g = await readGraph(routes);
      const index = g.index;
      const rootRead = await readNodeFully(routes, root);
      const first = await openStructure(routes, index, root, "first-rows");
      const runs = [];
      for (let run = 0; run < RUNS; run += 1)
        runs.push(await openStructure(routes, index, root, "first-rows"));
      const all = [];
      for (let run = 0; run < RUNS; run += 1)
        all.push(await openStructure(routes, index, root, "all-expanded"));

      // Stage 1: the per-batch recompute on the synthetic page.
      const expandedOpen = all[all.length - 1];
      const fake = fakePage(index, expandedOpen.structure, root, spec.forItems);
      const firstRowsBatch = measureBatch(index, first.structure, fake, root);
      const expandedBatch = measureBatch(index, expandedOpen.structure, fake, root);

      // Stage 2: element facts and catalog reads (warm, at one head).
      const elementAt = (detail, tag) => {
        if (detail.phase !== "ready") throw new Error("detail is not ready");
        const site = (detail.detail.elements ?? []).find(
          (candidate) =>
            (candidate.head.kind === "intrinsic" && candidate.head.tag === tag) ||
            (candidate.head.kind === "component" && candidate.head.binding.localName === tag),
        );
        if (site === undefined) throw new Error(`no ${tag} element`);
        return site.address;
      };
      const factsOut = [];
      for (const target of spec.facts) {
        const detail =
          target.node === root
            ? rootRead.detail
            : (await readNodeFully(routes, target.node)).detail;
        const address = elementAt(detail, target.tag);
        const ms = [];
        let bytes = 0;
        for (let run = 0; run < RUNS; run += 1) {
          const reply = await routes.post(element, { address });
          if (reply.status !== 200 || reply.body.outcome !== "element")
            throw new Error(`element: ${JSON.stringify(reply.body).slice(0, 400)}`);
          ms.push(reply.ms);
          bytes = reply.bytes;
        }
        factsOut.push({ label: target.label, ms, bytes });
      }
      /** @type {[string, object][]} */
      const queries = [
        ["catalog list", { kind: "list" }],
        [
          "catalog read: RecordList template, no fills",
          { kind: "read", template: { library: "RecordList" } },
        ],
        [
          "catalog read: RecordList template, collection filled",
          {
            kind: "read",
            template: { library: "RecordList" },
            fills: { collection: { kind: "literal", value: spec.catalog ? "clients" : "items" } },
          },
        ],
        ["catalog read: CRUD blueprint", { kind: "read-blueprint", blueprint: "CRUD" }],
      ];
      const catalogOut = [];
      for (const [label, query] of queries) {
        const ms = [];
        let bytes = 0;
        for (let run = 0; run < RUNS; run += 1) {
          const reply = await routes.post(catalog, { query });
          if (reply.status !== 200 || reply.body.outcome !== "catalog")
            throw new Error(`catalog ${label}: ${JSON.stringify(reply.body).slice(0, 400)}`);
          ms.push(reply.ms);
          bytes = reply.bytes;
        }
        catalogOut.push({ label, ms, bytes });
      }

      // Stage 2: gesture end to saved: write, then the store's re-read (graph, then the edited node to completion).
      const gestureOut = [];
      const profiler =
        settings.cpuProfile === undefined ? undefined : await inspectorProfiler(service.log(), 200);
      for (const target of spec.edits) {
        const writeMs = [],
          graphMs = [],
          detailMs = [],
          totalMs = [];
        let writeBytes = 0,
          detailBytes = 0,
          detailRequests = 0;
        let current = await readGraph(routes);
        let detail = (await readNodeFully(routes, target.node)).detail;
        for (let run = 0; run < RUNS; run += 1) {
          await settle(service);
          const address = elementAt(detail, target.tag);
          const operations = [
            {
              kind: "jsx.content.set",
              target: formatAuthoredSiteHandle(address),
              content: { kind: "text", text: `Edit ${target.tag} ${String(run)}` },
              ...(target.scope === undefined ? {} : { scope: target.scope }),
            },
          ];
          const saved = await send(operations, current.basis);
          if (saved.body.application.entries[0]?.outcome !== "changed")
            throw new Error(
              `write did not change: ${JSON.stringify(saved.body.application).slice(0, 400)}`,
            );
          const reread = await routes.post(graph, {});
          const after = await readNodeFully(routes, target.node);
          current = { ...current, basis: reread.body.basis };
          detail = after.detail;
          writeMs.push(saved.ms);
          graphMs.push(reread.ms);
          detailMs.push(after.ms);
          totalMs.push(saved.ms + reread.ms + after.ms);
          writeBytes = saved.bytes;
          detailBytes = after.bytes;
          detailRequests = after.requests;
        }
        gestureOut.push({
          label: target.label,
          write: writeMs,
          graph: graphMs,
          detail: detailMs,
          total: totalMs,
          writeBytes,
          detailBytes,
          detailRequests,
        });
      }
      if (profiler !== undefined) {
        await mkdir(settings.cpuProfile, { recursive: true });
        const files = await profiler.stop(join(settings.cpuProfile, `${spec.id}-gestures`));
        process.stdout.write(`${spec.id}: CPU profiles ${JSON.stringify(files)}\n`);
      }

      snapshot = { index, structure: expandedOpen.structure, fake };
      s12 = {
        graphRows: g.graph.rows.length,
        graphEdges: g.graph.edges.length,
        graphBytes: g.bytes,
        rootBytes: rootRead.bytes,
        open: { first, runs, all },
        graphWarm,
        graphFirst: firstGraph.ms,
        fake,
        firstRowsBatch,
        expandedBatch,
        expandedStats: { rows: expandedOpen.structure.rows.size, nodes: expandedOpen.nodes },
        facts: factsOut,
        catalog: catalogOut,
        gestures: gestureOut,
      };
    } else {
      const g = await readGraph(routes);
      const open = await openStructure(routes, g.index, root, "all-expanded");
      snapshot = {
        index: g.index,
        structure: open.structure,
        fake: fakePage(g.index, open.structure, root, spec.forItems),
      };
    }

    // Stage 3: moves, then the hit test on the Stage 1 snapshot.
    let moves;
    let hit;
    if (settings.stage3) {
      moves = await measureMoves(service, routes, send, root);
      hit = measureHitTest(snapshot.index, snapshot.structure, snapshot.fake);
    }

    failed = false;
    return {
      spec,
      files: Object.keys(spec.sources).length,
      sourceBytes: Object.values(spec.sources).reduce(
        (sum, text) => sum + Buffer.byteLength(text),
        0,
      ),
      fake: snapshot.fake,
      s12,
      moves,
      hit,
    };
  } finally {
    await service.stop();
    // A failed page keeps its project and service log.
    if (failed)
      process.stderr.write(
        `visual-editor-measure: ${spec.id} page failed; project and service.log kept in ${work}\n`,
      );
    else await rm(work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// Receipt

const git = (...args) => execFileSync("git", args, { cwd: REPOSITORY, encoding: "utf8" }).trim();
const uptimeLine = () => {
  try {
    return execFileSync("uptime", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
};
const cpu = () => {
  try {
    return (
      /^model name\s*:\s*(.+)$/mu.exec(readFileSync("/proc/cpuinfo", "utf8"))?.[1] ?? "unknown"
    );
  } catch {
    return "unknown";
  }
};
const load = () =>
  loadavg()
    .map((value) => value.toFixed(2))
    .join(" ");

function section12(p) {
  const open = (label, runs) => [
    row(
      `${label}: total (reads + builds)`,
      runs.map((run) => run.totalMs),
    ),
    row(
      `${label}: reads only`,
      runs.map((run) => run.readMs),
    ),
    row(
      `${label}: \`buildProjectionStructureV1\` calls, summed`,
      runs.map((run) => run.buildMs),
    ),
  ];
  const sample = p.open.runs[0],
    expanded = p.open.all[0];
  const batch = (label, b) => [
    row(`${label}: page + join + selection refresh`, b.total),
    row(`${label}: \`projectionStructurePageV1\``, b.page),
    row(`${label}: \`joinProjectionStructureV1\``, b.join),
    row(`${label}: \`refreshProjectionStructureSelectionV1\``, b.refresh),
  ];
  return [
    "### Fixture",
    "",
    `- Source: ${String(p.files)} files, ${String(p.sourceBytes)} bytes (before catalog writes). Projection graph: ${String(p.graphRows)} nodes, ${String(p.graphEdges)} edges; the graph reply is ${String(p.graphBytes)} bytes.`,
    `- Root \`decl:app#App\`: ${String(p.rootBytes)} reply bytes to completion.`,
    `- First-rows tree: ${String(p.firstRowsBatch.rows)} rows, ${String(sample.nodes)} nodes read, ${String(sample.requests)} read requests in ${String(sample.rounds)} rounds, ${String(sample.bytes)} reply bytes.`,
    `- Every use expanded: ${String(p.expandedStats.rows)} rows, ${String(p.expandedStats.nodes)} nodes read, ${String(expanded.requests)} read requests in ${String(expanded.rounds)} rounds, ${String(expanded.bytes)} reply bytes.`,
    `- Synthetic page (fully expanded tree, \`For\` x ${String(p.spec.forItems)}): ${String(p.fake.instances)} mounted instances, ${String(p.fake.matches)} matches, ${String(p.fake.dom)} DOM stand-ins. The most-rendered row has ${String(p.expandedBatch.selectedRenderings)} renderings; it is the selected row, one rendering clicked.`,
    "",
    "### Stage 1: structure open to first rows (routes + model)",
    "",
    `Over ${String(RUNS)} runs after the graph is read; the first run since the last write is in \`first\`.`,
    "",
    ...TABLE_HEAD,
    row("graph read (the tab's, before the structure; not in the totals)", p.graphWarm),
    `| graph read, first since the last revision | ${f(p.graphFirst)} | | | | ${f(p.graphFirst)} |`,
    ...open("open to first rows", p.open.runs),
    ...open("open with every use expanded", p.open.all),
    "",
    "### Stage 1: recompute per observation batch (D9), synthetic observation",
    "",
    `Synthetic: no browser. The observation is a fake that answers \`instances()\` and \`matches()\` from tables built from the expanded tree and \`contains\` walks a parent chain, so these numbers are the model's cost over a page this size, not the page's (a real observation's \`matches()\`, \`instances()\` and DOM \`contains\` are not included). ${String(MODEL_RUNS)} samples per row.`,
    "",
    ...TABLE_HEAD,
    ...batch(`first-rows tree (${String(p.firstRowsBatch.rows)} rows)`, p.firstRowsBatch),
    ...batch(`every use expanded (${String(p.expandedBatch.rows)} rows)`, p.expandedBatch),
    "",
    "### Stage 2: element facts, catalog reads",
    "",
    "Warm, at one head, through `/__karst/application/element` and `/__karst/application/catalog`; each sample is one request.",
    "",
    ...TABLE_HEAD,
    ...p.facts.map((item) =>
      row(`element facts: ${item.label} (${String(item.bytes)} B)`, item.ms),
    ),
    ...p.catalog.map((item) => row(`${item.label} (${String(item.bytes)} B)`, item.ms)),
    "",
    "### Stage 2: gesture end to saved",
    "",
    "`jsx.content.set` through `/__karst/application/write` to the saved reply (a real accepted revision), then the store's re-read: the graph at the new head, then the edited node's detail to completion. The accepted head is served and the folder write settled (untimed) before each sample.",
    "",
    ...TABLE_HEAD,
    ...p.gestures.flatMap((item) => [
      row(`${item.label}: write to saved reply (${String(item.writeBytes)} B)`, item.write),
      row(`${item.label}: graph re-read at the new head`, item.graph),
      row(
        `${item.label}: node detail re-read (${String(item.detailRequests)} request, ${String(item.detailBytes)} B)`,
        item.detail,
      ),
      row(`${item.label}: gesture end to saved and re-read`, item.total),
    ]),
    "",
  ];
}

const COUNT_HEAD = [
  "| Count per drag | median | min | max | drags |",
  "| --- | ---: | ---: | ---: | ---: |",
];
const countRow = (label, values) => {
  const s = stat(values);
  return `| ${label} | ${String(s.median)} | ${String(s.min)} | ${String(s.max)} | ${String(s.n)} |`;
};

function section3(p) {
  const m = p.moves,
    hit = p.hit;
  const pair = (item) => [
    ...(item.write.length === 0
      ? []
      : [
          row(`${item.label}: write to saved reply (${String(item.writeBytes)} B)`, item.write),
          row(`${item.label}: graph re-read at the new head`, item.graph),
          row(
            `${item.label}: tree re-read (first rows; ${String(item.treeRequests)} requests, ${String(item.treeBytes)} B, builds included)`,
            item.tree,
          ),
          row(`${item.label}: request to saved reply and re-read tree`, item.total),
        ]),
    ...(item.stopped === undefined
      ? []
      : [`| ${item.label}: **stopped early**: ${item.stopped} | | | | | |`]),
  ];
  const lines = [
    "### Stage 3: fixture",
    "",
    `- Tree at the Stage 3 head (first rows, nothing expanded): ${String(m.fixture.rows)} rows (${String(m.fixture.ownRows)} written in App), ${String(m.fixture.nodes)} nodes read, ${String(m.fixture.requests)} read requests, ${String(m.fixture.bytes)} reply bytes.`,
    `- Candidate source for the check and drag measurements: the \`${m.source}\` row. Planner pool: ${String(m.pool.size)} (destination row, position) pairs, ${String(m.pool.offered)} offered as moves; the others: ${
      m.pool.kinds
        .filter(([kind]) => kind !== "move")
        .map(([kind, count]) => `${kind} x ${String(count)}`)
        .join(", ") || "none"
    }. ${String(m.pool.factsReads)} element-facts reads to plan the pool (untimed).`,
    ...m.notes.map((note) => `- ${note}`),
    "",
    "### Stage 3: keyboard move, end to saved",
    "",
    `Each sample is one \`jsx.move\` entry the planner produced (\`planStructureMoveV1\`, from the tree rows and facts read through the element route; planning is untimed), sent through \`/__karst/application/write\` to its saved reply (a real accepted revision), then the store's re-read: the graph at the saved basis, then the first-rows tree built at it (reads and builds). Per row the moves alternate between two intents, so the project returns to its start after each pair; the moved row is found again through the reply's \`moved\` address. The accepted head is served and the folder write settled (untimed) before each sample. ${String(RUNS)} timed moves per row (an odd count is followed by one untimed move back).`,
    "",
    ...TABLE_HEAD,
    ...m.keyboard.flatMap(pair),
    ...(m.cross === undefined
      ? ["| cross-parent pair: none on this fixture (see Stage 3: fixture) | | | | | |"]
      : pair(m.cross)),
    "",
    "### Stage 3: check route",
    "",
    `\`POST /__karst/application/check\` with the planner's entry and the head basis, nothing saved. Each offered candidate (\`${m.source}\` to a destination row and position) is checked ${String(RUNS)} times in a row, so the first check of each candidate is not a cold one on the server (the head was just read); \`first\` below is the first sample of the row.`,
    "",
    ...TABLE_HEAD,
    row(
      "check, all candidates pooled",
      m.check.flatMap((item) => item.ms),
    ),
    row(
      "check, first request of each candidate",
      m.check.map((item) => item.ms[0]),
    ),
    ...m.check.map((item) =>
      row(`${item.label} (${item.verdict}, ${String(item.bytes)} B)`, item.ms),
    ),
    ...(m.refused === undefined
      ? ["| refused candidate: none refused | | | | | |"]
      : [
          row(
            `refused: ${m.refused.label} (status ${String(m.refused.status)}, ${m.refused.codes || "no code"}, ${String(m.refused.bytes)} B)`,
            m.refused.ms,
          ),
        ]),
    "",
    "### Stage 3: drag replay, check requests and facts reads",
    "",
    `Helm's drag module \`startStructureDragV1\` (\`structure-drag.ts\`) driven as the view will drive it: a drag starts once the source's facts are read (that read is outside the module's count and counted separately below); each pointer move hovers a candidate; the driver sends the check the module asks for (real \`/__karst/application/check\` request, one in flight, a newer candidate waits as queued, a reply is kept for its own entry) and, as the inspector session does, reads the facts of the rows a hovered candidate's plan waits for (real element route, once per row per drag), calling \`context()\` when they arrive. The check counts are \`drag.counts()\`; the tool checks its own request count against it; facts reads are the driver's. ${String(m.drag.moves)} pointer moves, one every ${String(m.drag.intervalMs)} ms, over ${String(m.drag.distinct)} distinct hovered candidates (${String(m.drag.offered)} the planner offers once facts are read), each held for four moves, then seven revisits of four moves; ${String(m.drag.offeredMoves)} of the moves are over an offered candidate. What is in flight depends on the routes' latency in this run. Candidates: ${m.drag.hovers.join("; ")}.`,
    "",
    ...COUNT_HEAD,
    countRow(
      "check requests (`counts().checks`)",
      m.drag.replays.map((r) => r.checks),
    ),
    countRow(
      "distinct offered candidates (`counts().candidates`)",
      m.drag.replays.map((r) => r.candidates),
    ),
    countRow(
      "rows whose facts the plans waited for (the driver's, as the session reads them)",
      m.drag.replays.map((r) => r.factsReads),
    ),
    countRow(
      "element-facts requests made, source included",
      m.drag.replays.map((r) => r.factsReadRequests),
    ),
    "",
    `Without the module's rules (a check per pointer move over an offered candidate, a facts read per move that needs one) a drag would make ${String(m.drag.offeredMoves)} check requests.`,
    "",
    ...TABLE_HEAD,
    row(
      "last pointer move to idle (outstanding requests answered)",
      m.drag.replays.map((r) => r.idleMs),
    ),
    "",
    "### Stage 3: per-`pointermove` hit test, in-process part",
    "",
    `**\`document.elementsFromPoint\` is not measured: there is no browser here; it is left to the browser check.** Measured: \`structureDragHitV1\` over a stand-in list (the hit element and its ancestors, topmost first; an element inside Helm or chat would end the search with no hit), the observation's \`resolve\` on the first element and the row lookup \`structureDragRowOfV1\` returns (one map lookup per hit). The synthetic page has ${String(hit.nodes)} DOM stand-ins; ${String(hit.sampled)} of them, evenly spread, are hit ${String(hit.passes)} times each (${String(hit.calls)} calls) over the fully expanded tree (${String(hit.rows)} rows). The fake \`resolve\` is a table lookup, so a real observation's resolve is not included, and the fake \`closest\` is a flag. Outcomes: ${hit.outcomes.map(([label, count]) => `${label} x ${String(count)}`).join(", ")}. The position within the hit's box (\`structureDropPositionV1\`) is arithmetic and not measured.`,
    "",
    ...TABLE_HEAD,
    row("hit test: `structureDragHitV1` per pointermove (closest + resolve + row lookup)", hit.hit),
    row("hit test: observation `resolve` alone, same stack", hit.resolve),
    row(
      `row lookup built once per join batch (\`structureDragRowOfV1\`, ${String(hit.rows)} rows)`,
      hit.build,
    ),
    row(
      `planner call per candidate (\`planStructureMoveV1\`, facts warm, ${String(m.planner.length)} calls)`,
      m.planner,
    ),
    "",
  ];
  return lines;
}

function section(p) {
  return [
    `## ${p.spec.label}`,
    "",
    p.spec.note,
    "",
    ...(p.s12 === undefined ? [] : section12({ ...p, ...p.s12 })),
    ...(p.moves === undefined ? [] : section3(p)),
  ].join("\n");
}

function header(before, after, commit) {
  return [
    `# Visual editor: ${settings.stage12 && settings.stage3 ? "Stage 1, 2 and 3" : settings.stage3 ? "Stage 3" : "Stage 1 and Stage 2"} measurements`,
    "",
    'Visual editor plan §4, §6 and §8 "Measure". Produced by',
    "`tools/visual-editor-measure.mjs`. No budgets: HUMAN sets them (design §12).",
    "",
    `- Machine: ${hostname()}, ${cpu()} (${String(cpus().length)} logical CPUs), node ${process.version}`,
    `- Commit: ${commit}; source runtime ${[...sourceDigests].join(", ") || "unknown"}; boundary mode \`${BOUNDARY_MODE}\``,
    `- Date: ${new Date().toLocaleDateString("sv")}`,
    `- Load average (1, 5, 15 min) before the run: ${before}; after: ${after}. \`uptime\` at the end: ${uptimeLine()}.`,
    `- Samples: ${String(RUNS)} runs per route measurement and ${String(MODEL_RUNS)} per in-process model measurement; median, nearest-rank p95, min, max, and the first sample. One session on one machine; other work may have been running.`,
    "- Routes are the real ones: a source service per page (`tools/karst-source.mjs start`, the checkout's source as native ESM under tsx: native folder binding, accepted history, filesystem writer, delivery) and the browser gateway's `/__karst/application/*` routes called with `fetch` over loopback, reply parsing included. Saves are real accepted revisions.",
    "- The Structure model (`buildProjectionStructureV1`, `projectionStructurePageV1`, `joinProjectionStructureV1`, `refreshProjectionStructureSelectionV1`) is the real code, run in the measuring process (native ESM under tsx) on the routes' replies.",
    "- **The page observation is synthetic.** No browser runs; `RuntimeObservationV1` is a fake that reproduces the page's mounted instances and matches from the source tree. The per-batch numbers measure the model, not the page.",
    "- Before each gesture sample the accepted head is served and the folder write settled (untimed), so a save's background delivery does not overlap the next sample. A person's next gesture can overlap it.",
    ...(settings.stage3
      ? [
          "- Stage 3 (moves): the move planner (`planStructureMoveV1`) is the real code, run in the measuring process; the write and check routes are the real ones; the drag replay drives Helm's drag module (`structure-drag.ts`). **`elementsFromPoint` is not measured** (no browser); the hit test's resolve is the synthetic observation's.",
        ]
      : []),
    "",
  ].join("\n");
}

const before = load();
const receipts = [];
for (const spec of settings.pages) receipts.push(await measurePage(spec));
const after = load();
const commit = `${git("rev-parse", "--short", "HEAD")} (${git("rev-parse", "--abbrev-ref", "HEAD")})${git("status", "--porcelain", "--", "packages").length > 0 ? " plus uncommitted changes under packages/" : ""}`;
await mkdir(dirname(settings.receipt), { recursive: true });
await writeFile(
  settings.receipt,
  [header(before, after, commit), ...receipts.map(section)].join("\n"),
);
process.stdout.write(`${settings.receipt}\n`);
