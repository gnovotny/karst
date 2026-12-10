// @vitest-environment jsdom
// Preparation harness for the unselected runtime-signal supplier. The installed browser still uses the
// Gate-S executor; this proves the two successor manifests reach client preflight, not activation.
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from "node:util";

import { expect, it } from "vitest";
import { createSignal } from "solid-js";
import {
  validatePatchManifest,
  type PatchManifest,
  type SiteTable,
  type SlotId,
} from "@karst/atlas";
import type { EmitRevisionOutput } from "@karst/client-compiler";

import * as webBackend from "../../solid-kernel/web/web.js";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { validateRuntimeSignalPlan } from "../../client-runtime/src/image/signal-origin";
import { clearSiteTables, setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import { assembleRevisionManifest } from "../src/client-revision";
import {
  ENTRY,
  MODULE,
  coldPlan,
  join,
  originAt,
  revision,
  type Joined,
  type Revision,
} from "./runtime-signal-plan-harness";

Object.defineProperty(globalThis, "TextEncoder", { configurable: true, value: NodeTextEncoder });
Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: NodeTextDecoder });
Object.defineProperty(globalThis, "Uint8Array", {
  configurable: true,
  value: new NodeTextEncoder().encode("").constructor,
});

const EDITOR = `${MODULE}#Editor` as SlotId;
const backendOps = webBackend as unknown as Record<string, unknown>;

// The same emitted ESM adapter used by runtime-signal-seam: only browser imports are substituted.
// Module definitions and site tables run on the real client store, without mounting an owner.
function siteTables(rev: Revision): ReadonlyMap<SlotId, SiteTable> {
  const store = installClientExecution();
  const tables = new Map<SlotId, SiteTable>();
  let code = new NodeTextDecoder().decode(rev.publication.cold.bytes);
  const imports = [...code.matchAll(/^import\s*\{([^}]*)\}\s*from\s*"([^"]+)";?\n/gmu)];
  if (imports.length !== 1) throw new Error(`expected one emitted import, got ${imports.length}`);
  const names: string[] = [];
  const values: unknown[] = [];
  for (const clause of imports[0]![1]!.split(",")) {
    const [imported, local] = clause.trim().split(/\s+as\s+/u);
    const value = backendOps[imported!] ?? { createSignal }[imported as "createSignal"];
    if (typeof value !== "function") throw new Error(`unresolved emitted import ${imported}`);
    names.push(local ?? imported!);
    values.push(value);
  }
  code = code.replace(imports[0]![0], "").replace(/^export default /mu, "const _$moduleInit = ");
  try {
    setSiteModuleUrl(rev.publication.cold.url);
    const initialize = new Function(...names, `${code}\nreturn _$moduleInit;`)(...values) as (
      client: ClientExecutionContext,
    ) => void;
    initialize({
      ...store,
      _$sites: (slot, table) => {
        tables.set(slot, table);
        store._$sites(slot, table);
      },
    });
    return tables;
  } finally {
    store.dispose();
    clearSiteTables();
    setSiteModuleUrl(undefined);
  }
}

function manifest(previous: Revision, current: Revision, joined: Joined): PatchManifest {
  const emit: EmitRevisionOutput = {
    cold: current.publication.cold,
    library: current.publication.library,
    ecosystem: current.publication.ecosystem,
    linkOwners: [],
    sites: new Map(),
    ecosystemTouched: current.publication.ecosystemTouched,
    dynamicModules: current.publication.dynamicModules,
    authoredImportTables: current.publication.authoredImportTables,
    projectNamespaces: current.publication.projectNamespaces,
    keyedCallbacksClosed: true,
    authoredSiteBindings: current.publication.authoredSiteBindings,
    authoredSiteAttributes: current.publication.authoredSiteAttributes,
    signalFacts: current.publication.signalFacts,
  };
  return assembleRevisionManifest({
    emit,
    image: { imageId: current.imageId },
    projectId: current.head.projectId,
    entry: ENTRY,
    patch: {
      compilerExecutionId: current.publication.compilerExecutionId,
      predecessorImageId: previous.imageId,
      deltas: [],
      removed: [],
      sourceTarget: joined.sourceTarget,
      applicationPlan: joined.applicationPlan,
      signalPlan: joined.plan,
    },
  }) as PatchManifest;
}

const source = (initializer: string, attribute: string) => `import { createSignal } from "solid-js";
export function Editor(props: {}) {
  const [draft, setDraft] = createSignal(${initializer});
  return <input ${attribute} value={String(draft())} onInput={(e) => setDraft(e.target.value)} />;
}
export function App(props: {}) { return <div><Editor /></div>; }
`;

it("preflights an opening and two real compiled successors with preserving and breaking source joins", async () => {
  const opening = await revision(source('""', 'aria-label="Draft"'), 0, "a");
  const preserving = await revision(source('""', 'aria-label="Changed draft"'), 1, "b");
  const breaking = await revision(source("0", 'aria-label="Changed draft"'), 2, "c");
  const first = await join(opening, preserving);
  const second = await join(preserving, breaking);

  expect(originAt(coldPlan(opening), EDITOR)).toHaveLength(1);
  expect(originAt(first.plan, EDITOR).map((row) => row.predecessor.kind)).toEqual(["preserved"]);
  expect(originAt(second.plan, EDITOR).map((row) => row.predecessor.kind)).toEqual(["none"]);
  for (const [previous, current, joined, installed] of [
    [opening, preserving, first, coldPlan(opening)],
    [preserving, breaking, second, first.plan],
  ] as const) {
    const candidate = manifest(previous, current, joined);
    expect(validatePatchManifest(candidate)).toEqual([]);
    expect(
      validateRuntimeSignalPlan({
        plan: candidate.signalPlan,
        installedPlan: installed,
        siteTables: siteTables(current),
      }),
    ).toEqual([]);
    expect(candidate.sourceTarget.rosterId).toBe(current.roster.rosterId);
    expect(candidate.applicationPlan.sourceTarget).toEqual(candidate.sourceTarget);
    expect(candidate.signalPlan.sourceTarget).toEqual(candidate.sourceTarget);
  }
});
