import { createRequire } from "node:module";
import { createHash } from "node:crypto";

import { parseSync, transformSync, type PluginItem, type TransformOptions } from "@babel/core";
import { describe, expect, it } from "vitest";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { normalizeProjectModules, printTopLevelDeclWithSites } from "@karst/nf-transform";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";

import {
  JSX_BACKEND_OPTIONS,
  ClientCompileError,
  ClientReservedAttributeError,
  managedQueryImportBindingId,
  transformDeclaration,
  declarationTag,
  tagModuleScope,
  type ManagedQueryReadPlan,
  type NfIdRecord,
} from "../src";
import type {
  AuthoredSiteEmissionInputV1,
  AuthoredStatementEmissionInputV1,
} from "../src/compile/contracts";
import { observeCompiledDeclaration } from "../src/compile/site-observation";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const require = createRequire(import.meta.url);
const jsxPlugin = require("@solidjs/babel-plugin") as PluginItem;

const DEF = "app/main.tsx#TaskList";
const CARD = "app/card.tsx#TaskCard";

const TASK_LIST = `import { createSignal, createMemo, createEffect, Show, For } from "solid-js";

function TaskList(props: { report: (value: number) => void; title: string }) {
  const [draft, setDraft] = createSignal("");
  const [items, setItems] = createSignal([]);
  const hasItems = createMemo(() => items().length > 0);
  createEffect(
    () => items().length,
    (n) => {
      props.report(n);
      return () => props.report(0);
    }
  );
  return (
    <section>
      <h2>{props.title}</h2>
      <input value={draft()} onInput={(e) => setDraft(e.target.value)} />
      <Show when={hasItems()} fallback={<p>No tasks</p>}>
        <ul>
          <For each={items()} keyed={(item) => item.id}>
            {(item) => <li>{item.title}</li>}
          </For>
        </ul>
      </Show>
    </section>
  );
}
`;

function nfIdOf(line: number, column: number): NfIdRecord {
  return { id: `nf:${line}:${column}`, startLine: line, startColumn: column };
}

function lineColOf(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 0x0a) {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

function runTransform(
  source: string,
  over: {
    def?: string;
    slotIds?: ReadonlySet<string>;
    nfIdOf?: (line: number, column: number) => string | NfIdRecord | undefined;
    moduleBound?: ReadonlySet<string>;
    occupiedNames?: ReadonlySet<string>;
    mintedSiteWrappers?: ReadonlySet<string>;
    managedQueryReads?: readonly ManagedQueryReadPlan[];
    authoredSites?: readonly AuthoredSiteEmissionInputV1[];
    authoredStatements?: readonly AuthoredStatementEmissionInputV1[];
    runtimeTracking?: true;
  } = {},
) {
  return transformDeclaration({
    ...(over.runtimeTracking === undefined ? {} : { runtimeTracking: over.runtimeTracking }),
    def: over.def ?? DEF,
    source,
    nfIdOf: over.nfIdOf ?? nfIdOf,
    slotIds: over.slotIds ?? new Set([DEF]),
    moduleBound: over.moduleBound,
    occupiedNames: over.occupiedNames,
    mintedSiteWrappers: over.mintedSiteWrappers,
    managedQueryReads: over.managedQueryReads,
    authoredSites: over.authoredSites,
    authoredStatements: over.authoredStatements,
  });
}

function canonicalDeriveOptions(
  files: ReadonlyArray<{ readonly path: string; readonly source: string }>,
) {
  const imported = new Map<string, Set<string>>();
  const imports = /import\s+(?:type\s+)?\{([\s\S]*?)\}\s+from\s+["']([^"']+)["']/g;
  for (const file of files) {
    for (const match of file.source.matchAll(imports)) {
      const specifier = match[2]!;
      if (specifier === "solid-js" || specifier.startsWith(".") || specifier.startsWith("/")) {
        continue;
      }
      const names = imported.get(specifier) ?? new Set<string>();
      for (const item of match[1]!.split(",")) {
        const name = item
          .trim()
          .split(/\s+as\s+/u)[0]
          ?.trim();
        if (name !== undefined && name !== "") names.add(name);
      }
      imported.set(specifier, names);
    }
  }
  const componentPackage = [...imported.entries()].find(([, names]) =>
    [...names].some((name) => /^[A-Z]/u.test(name)),
  );
  return imported.size === 0
    ? undefined
    : {
        authorImportableMembership: new Map(
          [...imported.entries()].map(([specifier, names]) => [specifier, new Set(names)] as const),
        ),
        ...(componentPackage === undefined
          ? {}
          : {
              solidCatalogMembership: {
                packageSpecifier: componentPackage[0],
                componentNames: [...componentPackage[1]],
              },
            }),
      };
}

async function canonicalRunTransform(
  source: string,
  over: Parameters<typeof runTransform>[1] & {
    files?: ReadonlyArray<{ readonly path: string; readonly source: string }>;
    canonicalNfIdOf?: (record: NfIdRecord) => string | NfIdRecord | undefined;
  } = {},
) {
  if (over.authoredSites !== undefined) return runTransform(source, over);
  const def = over.def ?? DEF;
  const path = def.slice(0, def.indexOf("#"));
  const files = over.files ?? [{ path, source }];
  const derived = await deriveProject(files, {
    routing: undefined,
    ...canonicalDeriveOptions(files),
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(
    derived,
    Object.freeze({
      sessionId: "identity-transform-test",
      walEpoch: "identity-transform-test-v1",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
  );
  const authoredSites = roster.rows.flatMap((row) => {
    if (row.kind !== "element") return [];
    const ownerPath =
      row.ref.container.kind === "declaration"
        ? row.ref.container.declaration.modulePath
        : row.ref.container.modulePath;
    if (ownerPath !== path) return [];
    return [
      Object.freeze({
        ref: row.ref,
        contentId: row.contentId,
        head: row.head,
      }),
    ];
  });
  const file = files.find((candidate) => candidate.path === path);
  if (file === undefined) throw new Error(`missing canonical source file for ${def}`);
  const exactStarts = new Map<string, NfIdRecord>();
  for (const row of roster.rows) {
    if (row.kind !== "element") continue;
    const ownerPath =
      row.ref.container.kind === "declaration"
        ? row.ref.container.declaration.modulePath
        : row.ref.container.modulePath;
    if (ownerPath !== path) continue;
    const position = lineColOf(file.source, row.span.start);
    exactStarts.set(`${position.line}:${position.column}`, {
      id: row.contentId,
      startLine: position.line,
      startColumn: position.column,
    });
  }
  return runTransform(source, {
    ...over,
    authoredSites: Object.freeze(authoredSites),
    nfIdOf: (line, column) => {
      const record = exactStarts.get(`${line}:${column}`);
      if (record === undefined) return (over.nfIdOf ?? nfIdOf)(line, column);
      const supplied = over.nfIdOf?.(line, column);
      return supplied ?? over.canonicalNfIdOf?.(record) ?? record;
    },
  });
}

async function canonicalRunTaskList(
  over: Parameters<typeof runTaskList>[0] & {
    files?: ReadonlyArray<{ readonly path: string; readonly source: string }>;
    canonicalNfIdOf?: (record: NfIdRecord) => string | NfIdRecord | undefined;
  } = {},
) {
  return canonicalRunTransform(TASK_LIST, over);
}

type BelowAdmissionAuthoredSiteFact = {
  readonly marker: string;
  readonly nth?: number;
  readonly siteId: string;
  readonly contentId: `b3:${string}`;
  readonly head: AuthoredSiteEmissionInputV1["head"];
};

function declarationRefOf(def: string) {
  const hash = def.indexOf("#");
  if (hash < 1 || hash === def.length - 1) throw new Error(`invalid fixture declaration ${def}`);
  return Object.freeze({
    scope: "module" as const,
    modulePath: def.slice(0, hash),
    localName: def.slice(hash + 1),
  });
}

function belowAdmissionRunTransform(
  source: string,
  facts: readonly BelowAdmissionAuthoredSiteFact[],
  over: Parameters<typeof runTransform>[1] = {},
) {
  const def = over.def ?? DEF;
  const declaration = declarationRefOf(def);
  const exactStarts = new Map<string, NfIdRecord>();
  const authoredSites = facts.map((fact) => {
    const position = lineColOf(source, nthIndex(source, fact.marker, fact.nth ?? 0));
    exactStarts.set(`${position.line}:${position.column}`, {
      id: fact.contentId,
      startLine: position.line,
      startColumn: position.column,
    });
    return Object.freeze({
      ref: Object.freeze({
        container: Object.freeze({ kind: "declaration" as const, declaration }),
        siteId: fact.siteId,
      }),
      contentId: fact.contentId,
      head: fact.head,
    });
  });
  return runTransform(source, {
    ...over,
    authoredSites: Object.freeze(authoredSites),
    nfIdOf: (line, column) => {
      const record = exactStarts.get(`${line}:${column}`);
      return record ?? (over.nfIdOf ?? nfIdOf)(line, column);
    },
  });
}

function spanAt(
  source: string,
  start: number,
  length: number,
): {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
} {
  const startPos = lineColOf(source, start);
  const endPos = lineColOf(source, start + length);
  return {
    startLine: startPos.line,
    startColumn: startPos.column,
    endLine: endPos.line,
    endColumn: endPos.column,
  };
}

function nthIndex(source: string, snippet: string, n: number): number {
  let from = 0;
  for (let i = 0; i <= n; i += 1) {
    const start = source.indexOf(snippet, from);
    if (start < 0) throw new Error(`missing ${JSON.stringify(snippet)} #${n}`);
    if (i === n) return start;
    from = start + 1;
  }
  throw new Error("unreachable");
}

function managedPlan(
  source: string,
  snippet: string,
  over: {
    nth?: number;
    def?: string;
    bindingId?: ManagedQueryReadPlan["bindingId"];
    queryUseSiteId?: string;
    invocation?: ManagedQueryReadPlan["invocation"];
    queryId?: string;
    role?: "call" | "value";
    arguments?: ManagedQueryReadPlan["contract"]["arguments"];
  } = {},
): ManagedQueryReadPlan {
  const start = nthIndex(source, snippet, over.nth ?? 0);
  const role = over.role ?? "call";
  const callee = role === "call" ? /^[A-Za-z_$][\w$]*/u.exec(snippet)?.[0] : undefined;
  const span = spanAt(source, start, callee?.length ?? snippet.length);
  const queryUseSiteId = over.queryUseSiteId ?? "use-1";
  const invocation = over.invocation ?? "createMemo";
  return {
    ownerSlot: over.def ?? "app/main.tsx#App",
    bindingId: over.bindingId ?? "decl:1:1:1:2",
    queryUseSiteId,
    invocation,
    queryId: over.queryId ?? "query-todos",
    contract: Object.freeze({
      arguments: over.arguments ?? Object.freeze({ elements: Object.freeze([]) }),
      result: Object.freeze({ kind: "array", element: Object.freeze({ kind: "string" }) }),
    }),
    sourceUse: {
      path: "app/main.tsx",
      start,
      end: start + snippet.length,
      role,
      occurrencePath: "root.0",
    },
    printed: {
      useSiteId: queryUseSiteId,
      role,
      ...span,
    },
  };
}

function runTaskList(
  over: {
    def?: string;
    slotIds?: ReadonlySet<string>;
    nfIdOf?: (line: number, column: number) => string | NfIdRecord | undefined;
  } = {},
) {
  return runTransform(TASK_LIST, over);
}

function expectNoKarstPrimitiveHelper(code: string): void {
  expect(code).not.toMatch(/_\$signalFor/);
  expect(code).not.toMatch(/_\$cell\s*\(/);
  expect(importedLocals(code).filter((n) => n === "_$cell" || n === "_$signalFor")).toEqual([]);
}

function jsxBackend(code: string): string {
  const common: TransformOptions = {
    filename: "t.tsx",
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["jsx", "typescript"] },
  };
  const result = transformSync(code, {
    ...common,
    plugins: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS }]],
  });
  if (result?.code == null) throw new Error("jsx backend produced no code");
  return result.code;
}

function importedLocals(code: string): string[] {
  const ast = parseSync(code, {
    sourceType: "module",
    babelrc: false,
    configFile: false,
    filename: "imported.tsx",
    parserOpts: { plugins: ["jsx", "typescript"] },
  });
  if (ast == null) throw new Error("parse failed");
  const names: string[] = [];
  for (const stmt of ast.program.body) {
    if (stmt.type !== "ImportDeclaration") continue;
    for (const spec of stmt.specifiers) names.push(spec.local.name);
  }
  return names;
}

function functionText(code: string, name: string): string {
  const start = code.indexOf(`function ${name}`);
  expect(start).toBeGreaterThan(-1);
  const paren = code.indexOf("(", start);
  expect(paren).toBeGreaterThan(-1);
  let depth = 0;
  let i = paren;
  for (; i < code.length; i += 1) {
    if (code[i] === "(") depth += 1;
    else if (code[i] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const brace = code.indexOf("{", i);
  depth = 0;
  for (let j = brace; j < code.length; j += 1) {
    if (code[j] === "{") depth += 1;
    else if (code[j] === "}") {
      depth -= 1;
      if (depth === 0) return code.slice(start, j + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

function clientDestructureNames(code: string): string[] {
  const ast = parseSync(code, {
    sourceType: "module",
    babelrc: false,
    configFile: false,
    filename: "client.tsx",
    parserOpts: { plugins: ["jsx", "typescript"] },
  });
  if (ast == null) throw new Error("parse failed");
  const exported = ast.program.body.find((s) => s.type === "ExportDefaultDeclaration");
  if (exported === undefined || exported.type !== "ExportDefaultDeclaration") {
    throw new Error("no default export");
  }
  const fn = exported.declaration;
  if (fn.type !== "ArrowFunctionExpression" || fn.body.type !== "BlockStatement") {
    throw new Error("default is not a block arrow");
  }
  const first = fn.body.body[0];
  if (first === undefined || first.type !== "VariableDeclaration") {
    throw new Error("no destructure");
  }
  const id = first.declarations[0]?.id;
  if (id === undefined || id.type !== "ObjectPattern") throw new Error("no object pattern");
  const names: string[] = [];
  for (const prop of id.properties) {
    if (prop.type !== "ObjectProperty" || prop.key.type !== "Identifier") continue;
    names.push(prop.key.name);
  }
  return names;
}

function expectClientError(run: () => unknown): ClientCompileError {
  try {
    run();
    throw new Error("expected ClientCompileError");
  } catch (e) {
    expect(e).toBeInstanceOf(ClientCompileError);
    return e as ClientCompileError;
  }
}

async function expectClientErrorAsync(run: () => Promise<unknown>): Promise<ClientCompileError> {
  try {
    await run();
    throw new Error("expected ClientCompileError");
  } catch (e) {
    expect(e).toBeInstanceOf(ClientCompileError);
    return e as ClientCompileError;
  }
}

describe("declarationTag", () => {
  it("declarationTag is 8 lowercase hex of sha256(def), wide enough for the +9-column shift", () => {
    const tag = declarationTag(DEF);
    expect(tag).toBe(createHash("sha256").update(DEF, "utf8").digest("hex").slice(0, 8));
    expect(tag).toMatch(/^[0-9a-f]{8}$/);
    expect(`$${tag}`).toHaveLength(9);
    expect(declarationTag("app/other.tsx#Other")).not.toBe(tag);
  });
});

describe("identity transform (a)(b)(d)(e)(f)", () => {
  it("consumes the complete canonical JSX roster while emitting runtime bindings only for component heads", () => {
    const source = `import { Show } from "solid-js";
function TaskList() {
  return <><div /><Show when={true} /></>;
}
`;
    const declaration = Object.freeze({
      scope: "module" as const,
      modulePath: "app/main.tsx",
      localName: "TaskList",
    });
    const occurrences = [
      { marker: "<>", siteId: "s-fragment", head: { kind: "fragment" as const } },
      { marker: "<div", siteId: "s-div", head: { kind: "intrinsic" as const, tag: "div" } },
      {
        marker: "<Show",
        siteId: "s-show",
        head: { kind: "control-flow" as const, binding: "Show" as const },
      },
    ].map((occurrence, index) => {
      const position = lineColOf(source, source.indexOf(occurrence.marker));
      return Object.freeze({
        ...occurrence,
        position,
        contentId: `b3:${String(index + 1).repeat(32)}` as const,
      });
    });
    const authoredSites = occurrences.map((occurrence) =>
      Object.freeze({
        ref: Object.freeze({
          container: Object.freeze({ kind: "declaration" as const, declaration }),
          siteId: occurrence.siteId,
        }),
        contentId: occurrence.contentId,
        head: occurrence.head,
      }),
    );
    const contentIdAt = new Map(
      occurrences.map((occurrence) => [
        `${occurrence.position.line}:${occurrence.position.column}`,
        occurrence.contentId,
      ]),
    );

    const out = runTransform(source, {
      authoredSites,
      nfIdOf: (line, column) => ({
        id: contentIdAt.get(`${line}:${column}`)!,
        startLine: line,
        startColumn: column,
      }),
    });

    expect(Object.keys(out.sites)).toEqual(["s-show"]);
    expect(out.authoredSiteBindings.map((row) => row.ref.siteId)).toEqual(["s-show"]);
    expect(out.code).toContain("<div />");
    expect(out.code).toContain(`_$at(Show, __SITES$${out.tag}.s-show, "show")`);
  });

  it("(a) native createSignal/createMemo/createEffect calls and solid-js imports survive emitted ESM", async () => {
    const out = await canonicalRunTaskList();
    expect(out.tag).toBe(declarationTag(DEF));
    expect(out.code).toMatch(/import\s*\{[^}]*createSignal[^}]*\}\s*from\s*["']solid-js["']/);
    // The identity transform wraps every native createSignal call as
    // _$origin("<declarationSlot>", "oN", …); the native call itself is
    // unchanged and not relocated, and the slot is the chunk's own `def`.
    expect(out.code).toContain(
      `const [draft, setDraft] = _$origin("${DEF}", "o0", createSignal(""))`,
    );
    expect(out.code).toContain(
      `const [items, setItems] = _$origin("${DEF}", "o1", createSignal([]))`,
    );
    expect(out.code).toMatch(/createMemo\(\s*\(\)\s*=>\s*items\(\)\.length\s*>\s*0\s*\)/);
    expect(out.code).toMatch(/createEffect\(\s*\(\)\s*=>\s*items\(\)\.length/);
    expectNoKarstPrimitiveHelper(out.code);
    expect(out.code).not.toMatch(/const\s+__DEF\b/);
    expect(out.code).not.toMatch(/latest\s*\(/);
    expect(out.code).not.toMatch(/<Loading\b/);
    expect(out.code).not.toMatch(/\bid\s*:\s*["']app\/main\.tsx#TaskList["']/);
  });

  it("(b)(d) Show/For kinds, native tags untouched, imported vs _$ref, static sibling tokens", async () => {
    const out = await canonicalRunTaskList();
    const tag = out.tag;
    const [showSite, forSite] = out.authoredSiteBindings.map((row) => row.siteId);
    expect(showSite).toBeDefined();
    expect(forSite).toBeDefined();
    expect(out.code).toContain(
      `const Show$${showSite}$${tag} = _$at(Show, __SITES$${tag}.${showSite}, "show")`,
    );
    expect(out.code).toContain(
      `const For$${forSite}$${tag} = _$at(For, __SITES$${tag}.${forSite}, "for", {`,
    );
    expect(out.code).toContain(`<Show$${showSite}$${tag}`);
    expect(out.code).toContain(`<For$${forSite}$${tag}`);
    expect(out.code).toContain("<section>");
    expect(out.code).toContain("<ul>");
    expect(out.code).toContain("<li>");
    expect(out.code).not.toMatch(/<_?[uU]l\$/);
    expect(out.code).not.toMatch(/\?\?/);

    const siblings = `import { TaskCard } from "./card";
function TaskList(props: { report: (value: number) => void; title: string }) {
  return (
    <div>
      <TaskCard />
      <TaskCard />
    </div>
  );
}
`;
    const sib = await canonicalRunTransform(siblings, {
      slotIds: new Set([DEF, CARD]),
      files: [
        { path: "app/main.tsx", source: siblings },
        {
          path: "app/card.tsx",
          source: "export function TaskCard(props: {}) { return <div />; }\n",
        },
      ],
    });
    const [firstCardSite, secondCardSite] = sib.authoredSiteBindings.map((row) => row.siteId);
    expect(firstCardSite).toBeDefined();
    expect(secondCardSite).toBeDefined();
    expect(sib.code).toContain(
      `const TaskCard$${firstCardSite}$${sib.tag} = _$at(_$ref("${CARD}"), __SITES$${sib.tag}.${firstCardSite}, "site")`,
    );
    expect(sib.code).toContain(
      `const TaskCard$${secondCardSite}$${sib.tag} = _$at(_$ref("${CARD}"), __SITES$${sib.tag}.${secondCardSite}, "site")`,
    );
    expect(sib.code).not.toMatch(/_\$at\(TaskCard\s*,/);
    expect(sib.code).not.toMatch(/_\$ref\([^)]+\)\s*\?\?/);
    const body = functionText(sib.code, "TaskList");
    expect(body).not.toMatch(/(?<![\w$])TaskCard(?![\w$])/);
    expect(body).toContain(`TaskCard$${firstCardSite}$${sib.tag}`);
    expect(body).toContain(`TaskCard$${secondCardSite}$${sib.tag}`);

    const indexed = `import { For } from "solid-js";
function TaskList(props: { report: (value: number) => void; title: string }) {
  return <For each={props.items} keyed={false}>{(row) => <li>{row}</li>}</For>;
}
`;
    const idx = await canonicalRunTransform(indexed);
    const [indexSite] = idx.authoredSiteBindings.map((row) => row.siteId);
    expect(indexSite).toBeDefined();
    expect(idx.code).toContain(`_$at(For, __SITES$${idx.tag}.${indexSite}, "index")`);

    const again = await canonicalRunTransform(siblings, {
      slotIds: new Set([DEF, CARD]),
      files: [
        { path: "app/main.tsx", source: siblings },
        {
          path: "app/card.tsx",
          source: "export function TaskCard(props: {}) { return <div />; }\n",
        },
      ],
    });
    expect(again.sites).toEqual(sib.sites);
  });

  it("(e) one __SITES$<tag> per declaration; missing nfIdOf is ClientCompileError, never an empty string", async () => {
    const out = await canonicalRunTaskList();
    const matches = out.code.match(new RegExp(`const __SITES\\$${out.tag}\\s*=`, "g"));
    expect(matches).toHaveLength(1);
    const siteIds = out.authoredSiteBindings.map((row) => row.siteId);
    expect(Object.keys(out.sites)).toEqual(siteIds);
    for (const siteId of siteIds) {
      expect(out.sites[siteId]?.id).toBe(siteId);
      expect(out.sites[siteId]?.decl).toBe("TaskList");
      expect(out.sites[siteId]?.nfId).toMatch(/^b3:/);
      expect(out.sites[siteId]?.nfId).not.toBe("");
      expect(out.sites[siteId]?.span).toHaveLength(4);
    }

    const missing = expectClientError(() => runTaskList({ nfIdOf: () => undefined }));
    expect(missing.slot).toBe(DEF);
    expect(missing.phase).toBe("transform");
    expectClientError(() => runTaskList({ nfIdOf: () => "" }));
    expectClientError(() => runTaskList({ nfIdOf: () => " " }));
    expectClientError(() => runTaskList({ nfIdOf: () => "\t" }));
    const trimmed = await canonicalRunTaskList({
      canonicalNfIdOf: (record) => ({
        id: `  ${record.id}  `,
        startLine: record.startLine,
        startColumn: record.startColumn,
      }),
    });
    const [trimmedSite] = trimmed.authoredSiteBindings.map((row) => row.siteId);
    expect(trimmed.sites[trimmedSite!]?.nfId).toMatch(/^b3:/);
  });

  it("(f) ClientModuleInitializer destructures every _$ name; no _$ identifier in an import clause", async () => {
    const out = await canonicalRunTaskList();
    expect(out.code).toMatch(/export default \(client\) =>/);
    // TASK_LIST has native createSignal calls, so the wrap destructure gains
    // _$origin, the same way it gains _$managedQueryFactories when that
    // binding is used.
    expect(clientDestructureNames(out.code)).toEqual([
      "_$at",
      "_$define",
      "_$ref",
      "_$route",
      "_$notFound",
      "_$sites",
      "_$import",
      "_$namespace",
      "_$origin",
    ]);
    const sitesAt = out.code.indexOf(`_$sites("${DEF}", __SITES$${out.tag})`);
    const defineAt = out.code.indexOf(`_$define("${DEF}", TaskList)`);
    expect(sitesAt).toBeGreaterThan(-1);
    expect(defineAt).toBeGreaterThan(sitesAt);

    const imported = importedLocals(out.code);
    expect(imported.filter((n) => n.includes("_$"))).toEqual([]);

    const backend = jsxBackend(out.code);
    const backendImported = importedLocals(backend);
    for (const name of [
      "_$at",
      "_$cell",
      "_$signalFor",
      "_$define",
      "_$ref",
      "_$route",
      "_$sites",
      "_$import",
      "_$namespace",
    ]) {
      expect(backendImported).not.toContain(name);
    }
    expectNoKarstPrimitiveHelper(out.code);
  });
});

describe("runtime tracking emission", () => {
  const SOURCE = `import { Show } from "solid-js";
import { Portal } from "@solidjs/web";
function TaskList(props: { open: boolean }) {
  return (
    <section>
      <Show when={props.open}><p>open</p></Show>
      <template><i>inert</i></template>
      <Portal><b>out</b></Portal>
    </section>
  );
}
`;

  it("marks every walked intrinsic and declares one table naming element and component rows", async () => {
    const out = await canonicalRunTransform(SOURCE, { runtimeTracking: true });
    const mark = out.tracking!.markProperty;
    expect(out.tracking!.table).toBe(`_track$${out.tag}`);
    // section, p, template and b; `<i>` is inert template content and `Show` opens no frame.
    expect(
      [...out.code.matchAll(new RegExp(`prop:${mark.replace("$", "\\$")}=\\{(\\d+)\\}`, "gu"))].map(
        (m) => Number(m[1]),
      ),
    ).toEqual([0, 1, 2, 4]);
    const table = out.code.match(
      new RegExp(
        `const _track\\$${out.tag} = _\\$track\\("${DEF}", (\\[.*?\\]), (\\[.*\\]), (\\{.*?\\}), __SITES\\$${out.tag}\\)`,
        "su",
      ),
    );
    expect(table).not.toBeNull();
    const literal = (text: string): unknown => new Function(`return (${text});`)();
    const rows = literal(table![2]!) as [number, string, string, { kind: string; tag?: string }][];
    expect(rows.map(([, , , head]) => (head.kind === "intrinsic" ? head.tag : head.kind))).toEqual([
      "section",
      "p",
      "template",
      "component",
      "b",
    ]);
    expect(literal(table![3]!)).toEqual({ Portal: "@solidjs/web" });
    expect(out.code).toContain(`_$define("${DEF}", _track$${out.tag}.d(TaskList))`);
    expect(clientDestructureNames(out.code)).toContain("_$track");
  });

  it("tracking off emits no table, marker or binding and leaves the output unchanged", async () => {
    const off = await canonicalRunTransform(SOURCE);
    expect(off.tracking).toBeUndefined();
    expect(off.code).not.toContain("_$track");
    expect(off.code).not.toContain("_track$");
    expect(off.code).not.toContain("__karstTrack");
    expect(clientDestructureNames(off.code)).not.toContain("_$track");
    expect(off.code).toBe((await canonicalRunTransform(SOURCE)).code);
  });

  it("refuses an intrinsic naming a page-evidence attribute with KST_RESERVED_ATTRIBUTE, tracking on or off", async () => {
    for (const attribute of ['data-tro="1"', "DATA-TRO-TABLE", 'xlink:data-tro="x"']) {
      const source = `function TaskList() {\n  return <div ${attribute}>x</div>;\n}\n`;
      for (const runtimeTracking of [true, undefined] as const) {
        const error = await expectClientErrorAsync(() =>
          canonicalRunTransform(source, runtimeTracking ? { runtimeTracking } : {}),
        );
        expect(error).toBeInstanceOf(ClientReservedAttributeError);
        expect(error.code).toBe("KST_RESERVED_ATTRIBUTE");
        expect(error.fault).toBe("user");
        expect((error as ClientReservedAttributeError).repair.id).toBe("rename-reserved-attribute");
      }
    }
  });
});

describe("static-attribute digest", () => {
  // Exercise the compiler's digest rule directly against synthetic authored-site
  // facts. Admitted spreads deliberately suppress this optional correspondence
  // hint; the digest does not attempt to evaluate their effective props.
  const componentHead = { kind: "component" as const, binding: declarationRefOf(CARD) };

  function siteFacts(marker: string, siteId = "s0"): BelowAdmissionAuthoredSiteFact[] {
    return [
      {
        marker,
        siteId,
        contentId: `b3:${"c".repeat(32)}` as const,
        head: componentHead,
      },
    ];
  }

  // The digest is its own per-authored-site output list so an INTRINSIC
  // container can carry one too; a site with no digest is simply absent from it.
  function digestsOf(source: string, facts: readonly BelowAdmissionAuthoredSiteFact[]) {
    const out = belowAdmissionRunTransform(source, facts, { slotIds: new Set([DEF, CARD]) });
    return out.authoredSiteBindings.map(
      (binding) =>
        out.authoredSiteAttributes.find((row) => row.ref.siteId === binding.ref.siteId)
          ?.staticAttributes ?? null,
    );
  }

  const importLine = `import { TaskCard } from "./card";\n`;

  it("hashes a value-less (boolean) attribute", () => {
    const src = `${importLine}function TaskList() { return <TaskCard disabled />; }\n`;
    const [digest] = digestsOf(src, siteFacts("<TaskCard"));
    expect(digest).toMatch(/^b3:/);
  });

  it("an expression-container string literal or no-substitution template literal hashes the same as the plain literal", () => {
    const plainSrc = `${importLine}function TaskList() { return <TaskCard label="notes" />; }\n`;
    const exprSrc = `${importLine}function TaskList() { return <TaskCard label={"notes"} />; }\n`;
    const templateSrc = `${importLine}function TaskList() { return <TaskCard label={\`notes\`} />; }\n`;
    const [plain] = digestsOf(plainSrc, siteFacts("<TaskCard"));
    const [exprLiteral] = digestsOf(exprSrc, siteFacts("<TaskCard"));
    const [templateLiteral] = digestsOf(templateSrc, siteFacts("<TaskCard"));
    expect(plain).toMatch(/^b3:/);
    expect(exprLiteral).toBe(plain);
    expect(templateLiteral).toBe(plain);
  });

  it("a dynamic (non-literal) expression attribute is ignored, not hashed; null with no other static attribute", () => {
    const src = `${importLine}function TaskList(props: { who: string }) { return <TaskCard label={props.who} />; }\n`;
    const [digest] = digestsOf(src, siteFacts("<TaskCard"));
    expect(digest).toBeNull();
  });

  it("a spread attribute is unknowable even alongside a static attribute", () => {
    const src = `${importLine}function TaskList(props: {}) { return <TaskCard label="notes" {...props} />; }\n`;
    const [digest] = digestsOf(src, siteFacts("<TaskCard"));
    expect(digest).toBeNull();
  });

  it("no attributes at all is null", () => {
    const src = `${importLine}function TaskList() { return <TaskCard />; }\n`;
    const [digest] = digestsOf(src, siteFacts("<TaskCard"));
    expect(digest).toBeNull();
  });

  it("two siblings differing only by attribute value get different digests", () => {
    // A `<TaskCard/>` root alone is the single-authored-site shape every other
    // case here uses; two siblings need a JSX parent, and when `authoredSites`
    // is supplied the roster must enumerate every occurrence in document order
    // — the wrapping fragment included (`identity transform (a)(b)(d)(e)(f)`
    // above covers that enumeration rule directly).
    const src = `${importLine}function TaskList() {
  return <><TaskCard label="notes" /><TaskCard label="title" /></>;
}
`;
    const facts = [
      {
        marker: "<>",
        siteId: "s-frag",
        contentId: `b3:${"e".repeat(32)}` as const,
        head: { kind: "fragment" as const },
      },
      {
        marker: "<TaskCard",
        nth: 0,
        siteId: "s0",
        contentId: `b3:${"c".repeat(32)}` as const,
        head: componentHead,
      },
      {
        marker: "<TaskCard",
        nth: 1,
        siteId: "s1",
        contentId: `b3:${"d".repeat(32)}` as const,
        head: componentHead,
      },
    ];
    const [first, second] = digestsOf(src, facts);
    expect(first).toMatch(/^b3:/);
    expect(second).toMatch(/^b3:/);
    expect(first).not.toBe(second);
  });

  it("the same static attributes hash equally regardless of source order or site position", () => {
    const src = `${importLine}function TaskList() {
  return <><TaskCard a="1" b="2" /><span />
      <TaskCard b="2" a="1" /></>;
}
`;
    const facts = [
      {
        marker: "<>",
        siteId: "s-frag",
        contentId: `b3:${"e".repeat(32)}` as const,
        head: { kind: "fragment" as const },
      },
      {
        marker: "<TaskCard",
        nth: 0,
        siteId: "s0",
        contentId: `b3:${"c".repeat(32)}` as const,
        head: componentHead,
      },
      {
        marker: "<span",
        siteId: "s-span",
        contentId: `b3:${"f".repeat(32)}` as const,
        head: { kind: "intrinsic" as const, tag: "span" },
      },
      {
        marker: "<TaskCard",
        nth: 1,
        siteId: "s7",
        contentId: `b3:${"d".repeat(32)}` as const,
        head: componentHead,
      },
    ];
    const [first, second] = digestsOf(src, facts);
    expect(first).toMatch(/^b3:/);
    expect(first).toBe(second);
  });
});

describe("wrap contract (c) — emitted shape, not jsdom", () => {
  it("emits _$at(Comp, site, kind) and leaves JSX so the backend builds getters; no spread, no eager children", async () => {
    const out = await canonicalRunTaskList();
    const [showSite] = out.authoredSiteBindings.map((row) => row.siteId);
    expect(showSite).toBeDefined();
    expect(out.code).toContain(`_$at(Show, __SITES$${out.tag}.${showSite}, "show")`);
    expect(out.code).not.toMatch(/\.\.\.\s*props\b/);
    expect(out.code).not.toMatch(/props\.children/);
    expect(out.code).not.toMatch(/createComponent\s*\(/);
    expect(out.code).toContain(`<Show$${showSite}$`);

    const backend = jsxBackend(out.code);
    expect(backend).toMatch(
      new RegExp(`_\\$createComponent\\(\\s*Show\\$${showSite}\\$[0-9a-f]{8}\\s*,`),
    );
    expect(backend).toMatch(/get when\s*\(/);
    expect(backend).toMatch(/get fallback\s*\(/);
    expect(backend).toMatch(/get children\s*\(/);
    expect(backend).toMatch(/get each\s*\(/);
    expect(backend).not.toMatch(/\.\.\.\s*props\b/);
    expect(backend).not.toMatch(/children:\s*props\.children/);
  });
});

describe("tagModuleScope (g)", () => {
  it("suffixes module-scope _tmpl$ with $tag, skips imports, and is a no-op on its own output", () => {
    const tag = declarationTag(DEF);
    const other = declarationTag("app/other.tsx#Other");
    const backend = `import { template as _$template } from "@solidjs/web";
var _tmpl$ = /*#__PURE__*/_$template(\`<ul>\`);
export default (client) => {
  return _tmpl$();
};`;
    const once = tagModuleScope(backend, tag);
    expect(once).toContain(`_tmpl$$${tag}`);
    expect(once).not.toMatch(/(?:^|[^$])_tmpl\$(?!\$)/);
    expect(once).toContain("import { template as _$template }");
    expect(once).not.toContain(`_$template$${tag}`);
    const twice = tagModuleScope(once, tag);
    expect(twice).toBe(once);
    expect(twice).not.toContain(`_tmpl$$${tag}$${tag}`);

    const a = tagModuleScope(backend, tag);
    const b = tagModuleScope(backend, other);
    expect(a).toContain(`_tmpl$$${tag}`);
    expect(b).toContain(`_tmpl$$${other}`);
    expect(a).not.toContain(`_tmpl$$${other}`);
    expect(b).not.toContain(`_tmpl$$${tag}`);
  });

  it("two declarations with <Show> at s1 emit non-colliding bindings; two <ul>s get distinct _tmpl$", async () => {
    const otherDef = "app/other.tsx#Other";
    const showSrc = (name: string) => `import { Show } from "solid-js";
function ${name}(props: { on: boolean }) {
  return <Show when={props.on}>ok</Show>;
}
`;
    const list = await canonicalRunTransform(showSrc("TaskList"));
    const other = await canonicalRunTransform(showSrc("Other"), { def: otherDef });
    expect(list.tag).toBe("0b2207f5");
    expect(other.tag).toBe("d491d1df");
    const [listShowSite] = list.authoredSiteBindings.map((row) => row.siteId);
    const [otherShowSite] = other.authoredSiteBindings.map((row) => row.siteId);
    expect(listShowSite).toBeDefined();
    expect(otherShowSite).toBeDefined();
    expect(list.code).toContain(`Show$${listShowSite}$${list.tag}`);
    expect(other.code).toContain(`Show$${otherShowSite}$${other.tag}`);
    expect(list.code).not.toContain(`Show$${otherShowSite}$${other.tag}`);
    expect(other.code).not.toContain(`Show$${listShowSite}$${list.tag}`);

    const ulSrc = (name: string) => `function ${name}() {
  return <ul></ul>;
}
`;
    const ulList = tagModuleScope(
      jsxBackend((await canonicalRunTransform(ulSrc("TaskList"))).code),
      list.tag,
    );
    const ulOther = tagModuleScope(
      jsxBackend((await canonicalRunTransform(ulSrc("Other"), { def: otherDef })).code),
      other.tag,
    );
    expect(ulList).toContain(`_tmpl$$${list.tag}`);
    expect(ulOther).toContain(`_tmpl$$${other.tag}`);
    expect(ulList).not.toContain(`_tmpl$$${other.tag}`);
    expect(ulOther).not.toContain(`_tmpl$$${list.tag}`);
  });

  it("tagModuleScope failures are ClientCompileError with phase tag", () => {
    const err = expectClientError(() => tagModuleScope("const <<<", declarationTag(DEF)));
    expect(err.phase).toBe("tag");
  });
});

describe("pins that go red under parent-only grouping or 0-based columns", () => {
  it("mixed-tag siblings are distinct canonical occurrences; occurrence order mints the ordinal", async () => {
    const src = `import { Show, For } from "solid-js";
function TaskList(props: { report: (value: number) => void; title: string }) {
  return (
    <div>
      <Show />
      <For />
    </div>
  );
}
`;
    const out = await canonicalRunTransform(src);
    const [showSite, forSite] = out.authoredSiteBindings.map((row) => row.siteId);
    expect(showSite).toBeDefined();
    expect(forSite).toBeDefined();
    expect(Object.keys(out.sites)).toEqual([showSite, forSite]);
    expect(out.code).toContain(`_$at(Show, __SITES$${out.tag}.${showSite}, "show")`);
    expect(out.code).toContain(`_$at(For, __SITES$${out.tag}.${forSite}, "for")`);
    expect(showSite).not.toBe(forSite);
  });

  it("span columns are 1-based UTF-16 (Babel loc.column + 1); <Show> on '  return <Show' is column 10", async () => {
    const src = `import { Show } from "solid-js";
function TaskList(props: { report: (value: number) => void; title: string }) {
  return <Show when={props.on} fallback={<span />}>ok</Show>;
}
`;
    const out = await canonicalRunTransform(src);
    const [showSite] = out.authoredSiteBindings.map((row) => row.siteId);
    expect(showSite).toBeDefined();
    expect(out.sites[showSite!]?.span[0]).toBe(3);
    expect(out.sites[showSite!]?.span[1]).toBe(10);
    expect(out.sites[showSite!]?.span).toHaveLength(4);
  });

  it("cond ? <Show/> : <Show/> share the ConditionalExpression parent and mint distinct occurrences", async () => {
    const src = `import { Show } from "solid-js";
function TaskList(props: { report: (value: number) => void; title: string }) {
  return props.on ? <Show /> : <Show />;
}
`;
    const out = await canonicalRunTransform(src);
    const [firstSite, secondSite] = out.authoredSiteBindings.map((row) => row.siteId);
    expect(firstSite).toBeDefined();
    expect(secondSite).toBeDefined();
    expect(Object.keys(out.sites).sort()).toEqual([firstSite, secondSite].sort());
    expect(out.code).toContain(`_$at(Show, __SITES$${out.tag}.${firstSite}, "show")`);
    expect(out.code).toContain(`_$at(Show, __SITES$${out.tag}.${secondSite}, "show")`);
  });

  it('imported Button is _$at(Button, …, "site"), not _$ref', async () => {
    const src = `import { Button } from "@kobalte/core/button";
function TaskList(props: { report: (value: number) => void; title: string }) {
  return <Button>Save</Button>;
}
`;
    const out = await canonicalRunTransform(src);
    const [buttonSite] = out.authoredSiteBindings.map((row) => row.siteId);
    expect(buttonSite).toBeDefined();
    expect(out.code).toContain(`_$at(Button, __SITES$${out.tag}.${buttonSite}, "site")`);
    expect(out.code).not.toMatch(/_\$ref\(/);
  });
});

describe("fail-closed guards", () => {
  it("For captures dynamic keyed natively; proven false selects index and opaque props withhold evidence", async () => {
    const forSrc = (attrs: string) => `import { For } from "solid-js";
function TaskList(props: { report: (value: number) => void; title: string }) {
  return <For each={props.items} ${attrs}>{(row) => <li>{row}</li>}</For>;
}
`;
    const forFacts = [
      {
        marker: "<For",
        siteId: "for",
        contentId: `b3:${"a".repeat(32)}` as const,
        head: { kind: "control-flow" as const, binding: "For" as const },
      },
      {
        marker: "<li",
        siteId: "li",
        contentId: `b3:${"b".repeat(32)}` as const,
        head: { kind: "intrinsic" as const, tag: "li" },
      },
    ];
    for (const attrs of ["keyed={props.keyed}", "keyed={false} {...props}"]) {
      const source = forSrc(attrs);
      const dynamic = belowAdmissionRunTransform(source, forFacts);
      expect(dynamic.code).toContain(`_$at(For, __SITES$${dynamic.tag}.for, "for")`);
      expect(dynamic.code).not.toContain("selectorPath");
      expect(observeCompiledDeclaration(source, dynamic, DEF).siteTree).toBeUndefined();
    }
    const spreadSource = forSrc("{...{ keyed: false }}");
    const spread = belowAdmissionRunTransform(spreadSource, forFacts);
    expect(spread.code).toContain(`_$at(For, __SITES$${spread.tag}.for, "index")`);
    expect(observeCompiledDeclaration(spreadSource, spread, DEF).siteTree?.[0]?.kind).toBe("index");
    const asConst = belowAdmissionRunTransform(forSrc("keyed={false as const}"), forFacts);
    const [asConstSite] = asConst.authoredSiteBindings.map((row) => row.siteId);
    expect(asConstSite).toBeDefined();
    expect(asConst.code).toContain(`_$at(For, __SITES$${asConst.tag}.${asConstSite}, "index")`);
    const lastWins = belowAdmissionRunTransform(
      forSrc("{...{ keyed: (item) => item.id }} keyed={false}"),
      forFacts,
    );
    const [lastWinsSite] = lastWins.authoredSiteBindings.map((row) => row.siteId);
    expect(lastWinsSite).toBeDefined();
    expect(lastWins.code).toContain(`_$at(For, __SITES$${lastWins.tag}.${lastWinsSite}, "index")`);
    const missing = belowAdmissionRunTransform(forSrc(""), forFacts);
    const [missingSite] = missing.authoredSiteBindings.map((row) => row.siteId);
    expect(missingSite).toBeDefined();
    expect(missing.code).toContain(`_$at(For, __SITES$${missing.tag}.${missingSite}, "for")`);
    // Ordering admits spread overlap, not duplicate explicit attributes or invalid JSX.
    await expect(canonicalRunTransform(forSrc("keyed={true} keyed={false}"))).rejects.toMatchObject(
      { code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD" },
    );
    expectClientError(() => belowAdmissionRunTransform(forSrc("keyed={}"), forFacts));
  });

  it("does not _$ref platform Show/For even when slotIds contains path#Show or a bare name", async () => {
    const src = `import { Show, For } from "solid-js";
function TaskList(props: { report: (value: number) => void; title: string }) {
  return (
    <div>
      <Show />
      <For />
    </div>
  );
}
`;
    const out = await canonicalRunTransform(src, {
      slotIds: new Set([DEF, "app/show.tsx#Show", "Show", "app/for.tsx#For", "For"]),
    });
    const [showSite, forSite] = out.authoredSiteBindings.map((row) => row.siteId);
    expect(showSite).toBeDefined();
    expect(forSite).toBeDefined();
    expect(out.code).toContain(`_$at(Show, __SITES$${out.tag}.${showSite}, "show")`);
    expect(out.code).toContain(`_$at(For, __SITES$${out.tag}.${forSite}, "for")`);
    expect(out.code).not.toMatch(/_\$ref\(/);
  });

  it("11R3: same-file Card is not ambiguous with another file's Card", () => {
    const src = `function Page(props) {
  return <Card />;
}
`;
    const out = belowAdmissionRunTransform(
      src,
      [
        {
          marker: "<Card",
          siteId: "card",
          contentId: `b3:${"c".repeat(32)}` as const,
          head: {
            kind: "component" as const,
            binding: declarationRefOf("app/a.tsx#Card"),
          },
        },
      ],
      {
        def: "app/a.tsx#Page",
        slotIds: new Set(["app/a.tsx#Page", "app/a.tsx#Card", "app/b.tsx#Card"]),
      },
    );
    expect(out.code).toContain('_$ref("app/a.tsx#Card")');
    expect(out.code).not.toContain('_$ref("app/b.tsx#Card")');
  });

  it("11R5: a foreign-imported tag is not _$ref'd to another file's same-spelled slot", async () => {
    const src = `import { Button } from "karst/catalog";
function A(props: {}) {
  return <Button>A</Button>;
}
`;
    const out = await canonicalRunTransform(src, {
      def: "app/a.tsx#A",
      slotIds: new Set(["app/a.tsx#A", "app/main.tsx#Button"]),
    });
    expect(out.code).toContain("_$at(Button,");
    expect(out.code).not.toContain('_$ref("app/main.tsx#Button")');
  });

  it("11R5: a project-imported tag resolves to the imported binding's slot, not a same-spelled other file", async () => {
    const src = `import { Button } from "./btn";
function A(props: {}) {
  return <Button />;
}
`;
    const out = await canonicalRunTransform(src, {
      def: "app/a.tsx#A",
      slotIds: new Set(["app/a.tsx#A", "app/btn.tsx#Button", "app/main.tsx#Button"]),
      files: [
        { path: "app/a.tsx", source: src },
        { path: "app/btn.tsx", source: "export function Button(props: {}) { return <div />; }\n" },
      ],
    });
    expect(out.code).toContain('_$ref("app/btn.tsx#Button")');
    expect(out.code).not.toContain('_$ref("app/main.tsx#Button")');
  });

  it("11R5: import { Button as B } resolves through the binding, not a same-spelled B elsewhere", async () => {
    const src = `import { Button as B } from "./btn";
function A(props: {}) {
  return <B />;
}
`;
    const out = await canonicalRunTransform(src, {
      def: "app/a.tsx#A",
      slotIds: new Set(["app/a.tsx#A", "app/btn.tsx#Button", "app/main.tsx#B"]),
      files: [
        { path: "app/a.tsx", source: src },
        { path: "app/btn.tsx", source: "export function Button(props: {}) { return <div />; }\n" },
      ],
    });
    expect(out.code).toContain('_$ref("app/btn.tsx#Button")');
    expect(out.code).not.toContain('_$ref("app/main.tsx#B")');
  });

  it("11R6: a destructured PascalCase prop keeps _$at inside the function", () => {
    const src = `function Card(props) { return <div>LOCAL</div>; }
function App({ Card }) {
  return <Card />;
}
`;
    const out = belowAdmissionRunTransform(
      src,
      [
        {
          marker: "<div",
          siteId: "local",
          contentId: `b3:${"e".repeat(32)}` as const,
          head: { kind: "intrinsic" as const, tag: "div" },
        },
        {
          marker: "<Card",
          siteId: "card",
          contentId: `b3:${"f".repeat(32)}` as const,
          head: {
            kind: "component" as const,
            binding: declarationRefOf("app/main.tsx#Card"),
          },
        },
      ],
      {
        def: "app/main.tsx#App",
        slotIds: new Set(["app/main.tsx#App", "app/main.tsx#Card"]),
      },
    );
    const body = functionText(out.code, "App");
    expect(body).toMatch(/_\$at\(\s*Card\s*,/);
    const before = out.code.slice(0, out.code.indexOf("function App"));
    expect(before).not.toMatch(/_\$at\(\s*Card\s*,/);
    expect(out.code).not.toContain('_$ref("app/main.tsx#Card")');
  });

  it("11R6: a PascalCase parameter keeps _$at inside the function", () => {
    const src = `function App(Card) {
  return <Card />;
}
`;
    const out = belowAdmissionRunTransform(
      src,
      [
        {
          marker: "<Card",
          siteId: "card",
          contentId: `b3:${"1".repeat(32)}` as const,
          head: {
            kind: "component" as const,
            binding: declarationRefOf("app/main.tsx#Card"),
          },
        },
      ],
      { def: "app/main.tsx#App", slotIds: new Set(["app/main.tsx#App"]) },
    );
    const body = functionText(out.code, "App");
    expect(body).toMatch(/_\$at\(\s*Card\s*,/);
    const before = out.code.slice(0, out.code.indexOf("function App"));
    expect(before).not.toMatch(/_\$at\(\s*Card\s*,/);
  });

  it("11R6: import { Card as Show } is kind site of the Card slot, not kind show", () => {
    const src = `import { Card as Show } from "./card";
function App(props) {
  return <Show />;
}
`;
    const out = belowAdmissionRunTransform(
      src,
      [
        {
          marker: "<Show",
          siteId: "show",
          contentId: `b3:${"2".repeat(32)}` as const,
          head: {
            kind: "component" as const,
            binding: declarationRefOf("app/card.tsx#Card"),
          },
        },
      ],
      {
        def: "app/main.tsx#App",
        slotIds: new Set(["app/main.tsx#App", "app/card.tsx#Card"]),
      },
    );
    expect(out.code).toContain('_$ref("app/card.tsx#Card")');
    expect(out.code).toMatch(/_\$at\(_\$ref\("app\/card\.tsx#Card"\),\s*[^,]+,\s*"site"\)/);
    expect(out.code).not.toMatch(/_\$at\(_\$ref\("app\/card\.tsx#Card"\),\s*[^,]+,\s*"show"\)/);
  });

  it("11R6: import { Show as Visible } is kind show", () => {
    const src = `import { Show as Visible } from "solid-js";
function App(props) {
  return <Visible when={true}>ok</Visible>;
}
`;
    const out = belowAdmissionRunTransform(src, [
      {
        marker: "<Visible",
        siteId: "visible",
        contentId: `b3:${"3".repeat(32)}` as const,
        head: { kind: "control-flow" as const, binding: "Show" as const },
      },
    ]);
    expect(out.code).toMatch(/_\$at\(\s*Visible\s*,\s*[^,]+,\s*"show"\)/);
    expect(out.code).not.toMatch(/_\$at\(\s*Visible\s*,\s*[^,]+,\s*"site"\)/);
  });

  it("11R7: App({ App }) keeps _$at inside the function; the prop is not the wrap slot", () => {
    const src = `function App({ App }) {
  return <App />;
}
`;
    const out = belowAdmissionRunTransform(
      src,
      [
        {
          marker: "<App",
          siteId: "app",
          contentId: `b3:${"4".repeat(32)}` as const,
          head: {
            kind: "component" as const,
            binding: declarationRefOf("app/main.tsx#App"),
          },
        },
      ],
      {
        def: "app/main.tsx#App",
        slotIds: new Set(["app/main.tsx#App"]),
      },
    );
    const body = functionText(out.code, "App");
    expect(body).toMatch(/_\$at\(\s*App\s*,/);
    const before = out.code.slice(0, out.code.indexOf("function App"));
    expect(before).not.toMatch(/_\$at\(/);
    expect(out.code).not.toContain('_$ref("app/main.tsx#App")');
  });

  it("11R7: an inner function App used as a tag is the inner binder, not the wrap slot", async () => {
    const src = `function App() {
  function App() {}
  return <App />;
}
`;
    const out = await canonicalRunTransform(src, {
      def: "app/main.tsx#App",
      slotIds: new Set(["app/main.tsx#App"]),
    });
    const body = functionText(out.code, "App");
    expect(body).toMatch(/_\$at\(\s*App\s*,/);
    const before = out.code.slice(0, out.code.indexOf("function App"));
    expect(before).not.toMatch(/_\$at\(/);
    expect(out.code).not.toContain('_$ref("app/main.tsx#App")');
  });

  it("11R7: recursion App(props) + <App /> is still the program-scope self slot", async () => {
    const src = `function App(props: {}) {
  return <App />;
}
`;
    const out = await canonicalRunTransform(src, {
      def: "app/main.tsx#App",
      slotIds: new Set(["app/main.tsx#App"]),
    });
    expect(out.code).toContain('_$ref("app/main.tsx#App")');
    const body = functionText(out.code, "App");
    expect(body).not.toMatch(/_\$at\(\s*App\s*,/);
  });

  it("11R7: an unbound tag is a user-fault code with bind-or-import-component", () => {
    const err = expectClientError(() =>
      belowAdmissionRunTransform(
        `function A(props) {
  return <Button>A</Button>;
}
`,
        [
          {
            marker: "<Button",
            siteId: "button",
            contentId: `b3:${"5".repeat(32)}` as const,
            head: {
              kind: "component" as const,
              binding: declarationRefOf("app/main.tsx#Button"),
            },
          },
        ],
        {
          def: "app/a.tsx#A",
          slotIds: new Set(["app/a.tsx#A", "app/main.tsx#Button"]),
        },
      ),
    );
    expect(err.code).toBe("KST_UNBOUND_COMPONENT_TAG");
    expect(err.fault).toBe("user");
    expect(err.phase).toBe("transform");
    expect(err.message).toMatch(/unbound component tag "Button"/);
    expect(err.message).not.toMatch(/app\/main\.tsx#Button/);
    expect(err).toHaveProperty("repair");
    expect(
      (err as ClientCompileError & { repair: { id: string; params: { tag: string } } }).repair,
    ).toEqual({
      id: "bind-or-import-component",
      params: { tag: "Button" },
    });
  });

  it.each([
    [
      "reassigned",
      `function App(props) {
  let Ctx = props.context;
  Ctx = props.other;
  return <Ctx value="dark" />;
}
`,
    ],
    [
      "nested block",
      `function App(props) {
  if (props.show) {
    const Ctx = props.context;
    return <Ctx value="dark" />;
  }
  return null;
}
`,
    ],
  ])("reads a %s component-local JSX head where its element is created", (kind, source) => {
    const out = belowAdmissionRunTransform(
      source,
      [
        {
          marker: "<Ctx",
          siteId: "context",
          contentId: `b3:${"6".repeat(32)}` as const,
          head: { kind: "lexical" as const, name: "Ctx" },
        },
      ],
      { def: "app/main.tsx#App" },
    );
    // The holder is declared first in the scope that binds `Ctx`; its getter reads `Ctx` per element.
    const holder =
      /const (Ctx\$context\$[0-9a-f]+) = \{\s*get at\(\) \{\s*return _\$at\(Ctx, /u.exec(out.code);
    expect(holder, out.code).not.toBeNull();
    expect(out.code).toContain(`<${holder![1]}.at value="dark" />`);
    const scope =
      kind === "nested block"
        ? out.code.indexOf("if (props.show) {")
        : out.code.indexOf("function App");
    expect(scope).toBeGreaterThanOrEqual(0);
    expect(out.code.indexOf(holder![0])).toBeGreaterThan(scope);
    expect(out.code.indexOf(holder![0])).toBeLessThan(out.code.indexOf("Ctx = props.context"));
    expect(out.mintedSiteWrappers).toEqual([holder![1]]);
  });

  it.each([
    [
      "a bare switch case",
      `function App(props) {
  switch (props.kind) {
    case "a":
      const Ctx = props.context;
      return <Ctx value="dark" />;
  }
  return null;
}
`,
      /case "a":\s*const Ctx\$context\$[0-9a-f]+ = \{\s*get at\(\)/u,
    ],
    [
      "a parameter default",
      `function App(props) {
  const cell = (Ctx, node = <Ctx value="dark" />) => node;
  return cell(props.context);
}
`,
      /node = \(\(\) => \{\s*const Ctx\$context\$[0-9a-f]+ = \{\s*get at\(\)[^]*?return <Ctx\$context\$[0-9a-f]+\.at value="dark" \/>;\s*\}\)\(\)/u,
    ],
    [
      "an expression-bodied arrow",
      `function App(props) {
  const cell = (Ctx) => <Ctx value="dark" />;
  return cell(props.context);
}
`,
      /Ctx => \{\s*const Ctx\$context\$[0-9a-f]+ = \{\s*get at\(\)[^]*?return <Ctx\$context\$[0-9a-f]+\.at value="dark" \/>;\s*\}/u,
    ],
  ])(
    "declares the site holder of a JSX head in %s where the element can reach it",
    (_kind, source, shape) => {
      const out = belowAdmissionRunTransform(
        source,
        [
          {
            marker: "<Ctx",
            siteId: "context",
            contentId: `b3:${"6".repeat(32)}` as const,
            head: { kind: "lexical" as const, name: "Ctx" },
          },
        ],
        { def: "app/main.tsx#App" },
      );
      expect(out.code).toMatch(shape);
    },
  );

  it("refuses a JSX head in a loop head that reads the loop's own binding", () => {
    const err = expectClientError(() =>
      belowAdmissionRunTransform(
        `function App(props) {
  for (let Ctx = props.context, node = <Ctx value="dark" />; ;) return node;
}
`,
        [
          {
            marker: "<Ctx",
            siteId: "context",
            contentId: `b3:${"6".repeat(32)}` as const,
            head: { kind: "lexical" as const, name: "Ctx" },
          },
        ],
        { def: "app/main.tsx#App" },
      ),
    );
    expect(err.code).toBe("KST_UNBOUND_COMPONENT_TAG");
    expect(err.fault).toBe("user");
  });

  it("11R14: a createSignal call without a solid-js import is not rewritten", () => {
    const src = `function App(props) {
  const [n, setN] = createSignal(0);
  return <div>{n}</div>;
}
`;
    const out = runTransform(src, {
      def: "app/main.tsx#App",
      slotIds: new Set(["app/main.tsx#App"]),
    });
    expect(out.code).toMatch(/const \[n, setN\] = createSignal\(0\)/);
    expect(out.code).not.toMatch(/from\s*["']solid-js["']/);
    expectNoKarstPrimitiveHelper(out.code);
  });

  it("11R16: occupied _$at is not the written site callee", () => {
    const src = `function App({ Card }) {
  function _$at() { return "AUTHOR-AT"; }
  return <Card />;
}
`;
    const out = belowAdmissionRunTransform(
      src,
      [
        {
          marker: "<Card",
          siteId: "card",
          contentId: `b3:${"6".repeat(32)}` as const,
          head: {
            kind: "component" as const,
            binding: declarationRefOf("app/main.tsx#Card"),
          },
        },
      ],
      {
        def: "app/main.tsx#App",
        slotIds: new Set(["app/main.tsx#App"]),
      },
    );
    expect(out.code).toMatch(/function _\$at\(/);
    expect(out.code).toMatch(/_\$at\$[0-9a-f]{8}\s*\(/);
    expect(out.code).not.toMatch(/const Card\$s1\$[0-9a-f]{8} = _\$at\s*\(/);
  });

  it("11R16: occupied __SITES$<tag> is not the site-table name", () => {
    const tag = declarationTag("app/main.tsx#App");
    const src = `function App({ Card }) {
  function __SITES$${tag}() { return "AUTHOR-SITES"; }
  return <Card />;
}
`;
    const out = belowAdmissionRunTransform(
      src,
      [
        {
          marker: "<Card",
          siteId: "card",
          contentId: `b3:${"7".repeat(32)}` as const,
          head: {
            kind: "component" as const,
            binding: declarationRefOf("app/main.tsx#Card"),
          },
        },
      ],
      {
        def: "app/main.tsx#App",
        slotIds: new Set(["app/main.tsx#App"]),
      },
    );
    expect(out.code).toMatch(new RegExp(`function __SITES\\$${tag}\\(`));
    expect(out.code).not.toMatch(new RegExp(`_\\$at\\([^,]+,\\s*__SITES\\$${tag}\\.`));
    expect(out.code).toMatch(/_\$at\$?[$\w]*\([^,]+,\s*_?_?\$?__SITES\$/);
  });

  it("11R16: occupied site-binding name is not the JSX identifier", () => {
    const tag = declarationTag("app/main.tsx#App");
    const src = `function Card(props) { return <div>LOCAL</div>; }
function App(props) {
  function Card$s1$${tag}() { return "AUTHOR-SITE"; }
  return <Card />;
}
`;
    const out = belowAdmissionRunTransform(
      src,
      [
        {
          marker: "<div",
          siteId: "local",
          contentId: `b3:${"8".repeat(32)}` as const,
          head: { kind: "intrinsic" as const, tag: "div" },
        },
        {
          marker: "<Card",
          siteId: "s1",
          contentId: `b3:${"9".repeat(32)}` as const,
          head: {
            kind: "component" as const,
            binding: declarationRefOf("app/main.tsx#Card"),
          },
        },
      ],
      {
        def: "app/main.tsx#App",
        slotIds: new Set(["app/main.tsx#App", "app/main.tsx#Card"]),
      },
    );
    expect(out.code).toMatch(new RegExp(`function Card\\$s1\\$${tag}\\(`));
    expect(out.code).not.toMatch(new RegExp(`<_?Card\\$s1\\$${tag}[\\s>]`));
    expect(out.code).toMatch(/_\$Card\$s1\$/);
  });

  it("11R16: generic createSignal type arguments and as assertions erase; calls survive", () => {
    const src = `import { createSignal } from "solid-js";
function App(props) {
  const [todos, setTodos] = createSignal<string[]>([]);
  const [title, setTitle] = createSignal("" as string);
  return <div>{title()}{todos().length}</div>;
}
`;
    const out = runTransform(src, {
      def: "app/main.tsx#App",
      slotIds: new Set(["app/main.tsx#App"]),
    });
    expect(out.code).toMatch(/createSignal\(\[\]\)/);
    expect(out.code).toMatch(/createSignal\(""\)/);
    expect(out.code).not.toContain("createSignal<");
    expect(out.code).not.toMatch(/as string/);
    expectNoKarstPrimitiveHelper(out.code);
  });

  it("11R16: wrap recognition requires the param spelling client", () => {
    const src = `export default (notClient) => {
  const { _$at, _$define, _$ref, _$route, _$sites, _$import, _$namespace } = notClient;
  function App(props) {
    return <div>ok</div>;
  }
};
`;
    const err = expectClientError(() =>
      runTransform(src, { def: "app/main.tsx#App", slotIds: new Set(["app/main.tsx#App"]) }),
    );
    expect(err.message).toMatch(/no component function/);
  });

  it("11R16: forged nfId string is carrier corruption, not a site record", async () => {
    const err = await expectClientErrorAsync(() =>
      canonicalRunTaskList({ nfIdOf: () => "FORGED-NF-ID" }),
    );
    expect(err.code).toBe("KST_CLIENT_COMPILE_FAILED");
    expect(err.message).toMatch(/does not verify|bare string/);
  });

  it("11R16: nfId record whose start is not the query is carrier corruption", async () => {
    const err = await expectClientErrorAsync(() =>
      canonicalRunTaskList({
        nfIdOf: () => ({ id: "FORGED-NF-ID", startLine: 1, startColumn: 1 }),
      }),
    );
    expect(err.code).toBe("KST_CLIENT_COMPILE_FAILED");
    expect(err.message).toMatch(/does not verify|recorded start/);
  });

  it("a ClientModuleInitializer-shaped module with raw untagged JSX is ClientCompileError, not dangling identifiers", () => {
    const spoof = `import { Show } from "solid-js";
export default (client) => {
  const { _$at, _$define, _$ref, _$route, _$notFound, _$sites, _$import, _$namespace } = client;
  function TaskList(props: { report: (value: number) => void; title: string }) {
    return <Show when={true}>ok</Show>;
  }
};
`;
    const err = expectClientError(() =>
      belowAdmissionRunTransform(spoof, [
        {
          marker: "<Show",
          siteId: "show",
          contentId: `b3:${"a".repeat(32)}` as const,
          head: { kind: "control-flow" as const, binding: "Show" as const },
        },
      ]),
    );
    expect(err.phase).toBe("transform");
    expect(err.message).toMatch(/untagged JSX/);
  });

  it("11R17: nested createSignal calls survive as native calls, not synthetic keys", () => {
    const src = `import { createSignal } from "solid-js";
function App(props) {
  const [n, setN] = createSignal({ x: createSignal(0) });
  return <div>ok</div>;
}
`;
    const out = runTransform(src, {
      def: "app/main.tsx#App",
      slotIds: new Set(["app/main.tsx#App"]),
    });
    // Both calls survive as native calls, not synthetic keys: the outer is
    // wrapped as o0 and the inner, nested unchanged inside it, as o1 — source
    // order decides the ordinal, not nesting depth.
    expect(out.code).toMatch(
      /_\$origin\("app\/main\.tsx#App", "o0", createSignal\(\{\s*x:\s*_\$origin\("app\/main\.tsx#App", "o1", createSignal\(0\)\)\s*\}\)\)/,
    );
    expect(out.code.match(/createSignal\s*\(/g)?.length).toBe(2);
    expectNoKarstPrimitiveHelper(out.code);
  });

  it("11R17: Inner's genuine nfId record at Card's query refuses", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `export function App(props: {}) {
  return (
    <div>
      <Card />
      <Inner />
    </div>
  );
}
export function Card(props: {}) { return <div>c</div>; }
export function Inner(props: {}) { return <div>i</div>; }
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const app = project.files[0]!.nf.children.find(
      (node) => node.kind === "ComponentDecl" && node.atoms[0] === "App",
    );
    expect(app).toBeDefined();
    const printed = printTopLevelDeclWithSites(app!, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
    const card = lineColOf(printed.text, printed.text.indexOf("<Card"));
    const inner = lineColOf(printed.text, printed.text.indexOf("<Inner"));
    const cardRec = printed.nfIdRecordAt(card.line, card.column);
    const innerRec = printed.nfIdRecordAt(inner.line, inner.column);
    expect(cardRec?.id).toBeDefined();
    expect(innerRec?.id).toBeDefined();
    expect(cardRec!.id).not.toBe(innerRec!.id);
    const err = await expectClientErrorAsync(() =>
      canonicalRunTransform(printed.text, {
        def: "app/main.tsx#App",
        slotIds: new Set(["app/main.tsx#App", "app/main.tsx#Card", "app/main.tsx#Inner"]),
        files: [
          {
            path: "app/main.tsx",
            source:
              printed.text +
              '\nexport function Card(props: {}) { return "card"; }\n' +
              'export function Inner(props: {}) { return "inner"; }\n',
          },
        ],
        nfIdOf: (line, column) => {
          if (line === card.line && column === card.column) return innerRec;
          return printed.nfIdRecordAt(line, column);
        },
      }),
    );
    expect(err.code).toBe("KST_CLIENT_COMPILE_FAILED");
    expect(err.message).toMatch(/does not verify|recorded start/);
  });

  it("11R18: an author Foo$s1$deadbeef is KST_UNBOUND_COMPONENT_TAG; a minted wrapper is skipped by the carried set", () => {
    const lookalike = `function App(props) {
  return <Foo$s1$deadbeef />;
}
`;
    const err = expectClientError(() =>
      belowAdmissionRunTransform(
        lookalike,
        [
          {
            marker: "<Foo$s1$deadbeef",
            siteId: "foo",
            contentId: `b3:${"b".repeat(32)}` as const,
            head: {
              kind: "component" as const,
              binding: declarationRefOf("app/main.tsx#Foo$s1$deadbeef"),
            },
          },
        ],
        {
          def: "app/main.tsx#App",
          slotIds: new Set(["app/main.tsx#App"]),
        },
      ),
    );
    expect(err.code).toBe("KST_UNBOUND_COMPONENT_TAG");
    expect(err.message).toMatch(/Foo\$s1\$deadbeef/);

    const ordinary = `function App(props) {
  return <Foo />;
}
`;
    const ordinaryErr = expectClientError(() =>
      belowAdmissionRunTransform(
        ordinary,
        [
          {
            marker: "<Foo",
            siteId: "foo",
            contentId: `b3:${"c".repeat(32)}` as const,
            head: {
              kind: "component" as const,
              binding: declarationRefOf("app/main.tsx#Foo"),
            },
          },
        ],
        {
          def: "app/main.tsx#App",
          slotIds: new Set(["app/main.tsx#App"]),
        },
      ),
    );
    expect(ordinaryErr.code).toBe("KST_UNBOUND_COMPONENT_TAG");

    const bound = `function Foo$s1$deadbeef(props) { return <div />; }
function App(props) {
  return <Foo$s1$deadbeef />;
}
`;
    const out = belowAdmissionRunTransform(
      bound,
      [
        {
          marker: "<div",
          siteId: "div",
          contentId: `b3:${"d".repeat(32)}` as const,
          head: { kind: "intrinsic" as const, tag: "div" },
        },
        {
          marker: "<Foo$s1$deadbeef",
          siteId: "foo",
          contentId: `b3:${"e".repeat(32)}` as const,
          head: {
            kind: "component" as const,
            binding: declarationRefOf("app/main.tsx#Foo$s1$deadbeef"),
          },
        },
      ],
      {
        def: "app/main.tsx#App",
        slotIds: new Set(["app/main.tsx#App", "app/main.tsx#Foo$s1$deadbeef"]),
      },
    );
    expect(Object.keys(out.sites).length).toBeGreaterThan(0);
    expect(out.mintedSiteWrappers.length).toBeGreaterThan(0);
  });

  it("11R19: an author tag that equals a minted wrapper is KST_UNBOUND_COMPONENT_TAG", () => {
    expect(declarationTag("app/main.tsx#App")).toBe("e55d0bc1");
    const src = `import { Button as Bar } from "@kobalte/core/button";
function App(props) {
  return <div><Bar /><Bar$s1$e55d0bc1 /></div>;
}
`;
    const err = expectClientError(() =>
      belowAdmissionRunTransform(
        src,
        [
          {
            marker: "<div",
            siteId: "div",
            contentId: `b3:${"f".repeat(32)}` as const,
            head: { kind: "intrinsic" as const, tag: "div" },
          },
          {
            marker: "<Bar",
            siteId: "bar",
            contentId: `b3:${"1".repeat(32)}` as const,
            head: {
              kind: "component" as const,
              binding: declarationRefOf("app/main.tsx#Bar"),
            },
          },
          {
            marker: "<Bar$s1$e55d0bc1",
            siteId: "lookalike",
            contentId: `b3:${"2".repeat(32)}` as const,
            head: {
              kind: "component" as const,
              binding: declarationRefOf("app/main.tsx#Bar$s1$e55d0bc1"),
            },
          },
        ],
        {
          def: "app/main.tsx#App",
          slotIds: new Set(["app/main.tsx#App"]),
        },
      ),
    );
    expect(err.code).toBe("KST_UNBOUND_COMPONENT_TAG");
    expect(err.message).toMatch(/Bar\$s1\$e55d0bc1/);
  });
});

describe("step 4 — JSX backend with JSX_BACKEND_OPTIONS differs from stock only as (a)–(g) predict", () => {
  it("accounted delta: site wrappers, ClientModuleInitializer, tagged templates; native primitives/getters/html stay", async () => {
    const stock = jsxBackend(TASK_LIST);
    const out = await canonicalRunTaskList();
    const tagged = tagModuleScope(jsxBackend(out.code), out.tag);

    expect(stock).toContain("_$createComponent(Show,");
    expect(stock).toContain("_$createComponent(For,");
    expect(stock).toMatch(/const \[draft, setDraft\] = createSignal\(""\)/);
    expect(stock).toContain("var _tmpl$ =");

    const [showSite, forSite] = out.authoredSiteBindings.map((row) => row.siteId);
    expect(showSite).toBeDefined();
    expect(forSite).toBeDefined();
    expect(tagged).toContain(`_$createComponent(Show$${showSite}$${out.tag},`);
    expect(tagged).toContain(`_$createComponent(For$${forSite}$${out.tag},`);
    // Accounted delta (signal-origin wrap): every native createSignal call is
    // wrapped as _$origin("<declarationSlot>", "oN", …), same as the
    // site-wrapper and ClientModuleInitializer deltas above — the call itself
    // is unchanged.
    expect(tagged).toContain(
      `const [draft, setDraft] = _$origin("${DEF}", "o0", createSignal(""))`,
    );
    expect(tagged).toContain(
      `const [items, setItems] = _$origin("${DEF}", "o1", createSignal([]))`,
    );
    expectNoKarstPrimitiveHelper(tagged);
    expect(tagged).toContain(`var _tmpl$$${out.tag} =`);
    expect(tagged).toContain(`_tmpl$2$${out.tag}`);
    expect(tagged).toMatch(/export default \(client\) =>/);
    expect(tagged).toContain(`_$sites("${DEF}", __SITES$${out.tag})`);
    expect(tagged).toContain(`_$define("${DEF}", TaskList)`);
    expect(tagged).toContain(`_$at(Show, __SITES$${out.tag}.${showSite}, "show")`);
    expect(tagged).toContain(`_$at(For, __SITES$${out.tag}.${forSite}, "for", {`);

    for (const html of [
      "`<ul>`",
      "`<section><h2></h2><input><!$><!/>`",
      "`<p>No tasks`",
      "`<li>`",
    ]) {
      expect(stock).toContain(html);
      expect(tagged).toContain(html);
    }
    expect(tagged).toMatch(/createMemo\(\(\) => items\(\)\.length > 0\)/);
    expect(tagged).toMatch(/createEffect\(\(\) => items\(\)\.length/);
    expect(tagged).toMatch(/get when\s*\(/);
    expect(tagged).toMatch(/get fallback\s*\(/);
    expect(tagged).toMatch(/get children\s*\(/);
    expect(tagged).toMatch(/get each\s*\(/);
    expect(tagged).toMatch(/keyed:\s*item\s*=>\s*item\.id/);
    expect(tagged).toContain('_$delegateEvents(["input"])');
    expect(tagged).not.toMatch(/latest\s*\(/);
    expect(tagged).not.toMatch(/\bLoading\b/);
    expect(tagged).not.toMatch(/\bid\s*:\s*["']app\/main\.tsx#TaskList["']/);
    expect(tagged).not.toMatch(/\.\.\.\s*props\b/);

    const stockImported = importedLocals(stock);
    const taggedImported = importedLocals(tagged);
    expect(stockImported.filter((n) => n.startsWith("_$")).sort()).toEqual(
      taggedImported.filter((n) => n.startsWith("_$")).sort(),
    );
    expect(taggedImported).not.toContain("_$at");
    expect(taggedImported).not.toContain("_$cell");
    expect(taggedImported).not.toContain("_$signalFor");
    expect(taggedImported).not.toContain("_$define");
    expect(taggedImported).not.toContain("_$ref");
    expect(taggedImported).not.toContain("_$sites");
  });
});

describe("exact managed query rewrite", () => {
  const APP = "app/main.tsx#App";

  function importedApp(body: string): string {
    return [
      'import { todos } from "./data";',
      'import { createMemo } from "solid-js";',
      "function App() {",
      body,
      "}",
      "",
    ].join("\n");
  }

  function bindingIdOf(
    source: string,
    snippet: string,
    nth = 0,
  ): ManagedQueryReadPlan["bindingId"] {
    const start = nthIndex(source, snippet, nth);
    const span = spanAt(source, start, snippet.length);
    return `decl:${span.startLine}:${span.startColumn}:${span.endLine}:${span.endColumn}`;
  }

  function transformApp(source: string, plans: readonly ManagedQueryReadPlan[]) {
    return runTransform(source, {
      def: APP,
      slotIds: new Set([APP]),
      managedQueryReads: plans,
    });
  }

  it("requires the printer's exact callee-Identifier span for a call marker", () => {
    const src = importedApp(
      '  const rows = createMemo(() => todos("a"));\n  return <div>{rows()}</div>;',
    );
    const plan = managedPlan(src, 'todos("a")', {
      def: APP,
      bindingId: bindingIdOf(src, "todos"),
      queryUseSiteId: "use-exact-callee",
    });
    const calleeStart = nthIndex(src, 'todos("a")', 0);
    const calleeSpan = spanAt(src, calleeStart, "todos".length);
    const out = transformApp(src, [
      {
        ...plan,
        printed: { ...plan.printed, ...calleeSpan },
      },
    ]);
    expect(out.code).toMatch(/_\$mq\$[\w$]*\("a"\)/);
    expect(out.code).not.toMatch(/todos\s*\(\s*"a"\s*\)/);
  });

  it("refuses an opaque bindingId instead of establishing authority from the marked use", () => {
    const src = importedApp(
      "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
    );
    const plan = managedPlan(src, "todos()", {
      def: APP,
      bindingId: "todos-binding" as ManagedQueryReadPlan["bindingId"],
      queryUseSiteId: "use-opaque-binding",
    });
    const err = expectClientError(() => transformApp(src, [plan]));
    expect(err.message).toMatch(/bindingId|binding identity|binding authority/);
  });

  it.each(["", "decl:1:2:3", "decl:0:1:1:2", "decl:1:4:1:3", "module:bad slot#todos", "opaque"])(
    "refuses malformed binding authority %j",
    (bindingId) => {
      const src = importedApp(
        "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
      );
      const err = expectClientError(() =>
        transformApp(src, [
          managedPlan(src, "todos()", {
            def: APP,
            bindingId: bindingId as ManagedQueryReadPlan["bindingId"],
            queryUseSiteId: "use-malformed",
          }),
        ]),
      );
      expect(err.message).toMatch(/malformed binding authority/);
    },
  );

  it("refuses an exact but unknown binding declaration span", () => {
    const src = importedApp(
      "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
    );
    const err = expectClientError(() =>
      transformApp(src, [
        managedPlan(src, "todos()", {
          def: APP,
          bindingId: "decl:99:1:99:6",
          queryUseSiteId: "use-unknown-binding",
        }),
      ]),
    );
    expect(err.message).toMatch(/unknown binding declaration/);
  });

  it("refuses whitespace identities and a printed useSite mismatch", () => {
    const src = importedApp(
      "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
    );
    const plan = managedPlan(src, "todos()", {
      def: APP,
      bindingId: bindingIdOf(src, "todos"),
      queryUseSiteId: "use-good",
    });
    const mismatch = {
      ...plan,
      printed: { ...plan.printed, useSiteId: "use-other" },
    };
    expect(expectClientError(() => transformApp(src, [mismatch])).message).toMatch(
      /inconsistent identity/,
    );
    expect(
      expectClientError(() =>
        transformApp(src, [
          {
            ...plan,
            queryUseSiteId: "use bad",
            printed: { ...plan.printed, useSiteId: "use bad" },
          },
        ]),
      ).message,
    ).toMatch(/inconsistent identity/);
  });

  it("preserves optional calls, TypeScript callee wrappers, arguments, spreads, and UTF-16 spans", () => {
    const src = importedApp(
      [
        '  const face = "😀";',
        "  const ids = [1, 2];",
        "  const rows = createMemo(() => (todos as unknown)!(face, ...ids));",
        "  const optional = createMemo(() => (todos as unknown)?.(face, ...ids));",
        "  return <div>{rows()}{optional()}</div>;",
      ].join("\n"),
    );
    const bindingId = bindingIdOf(src, "todos");
    const out = transformApp(src, [
      managedPlan(src, "todos as unknown", {
        nth: 0,
        def: APP,
        bindingId,
        queryUseSiteId: "use-wrapped",
      }),
      managedPlan(src, "todos as unknown", {
        nth: 1,
        def: APP,
        bindingId,
        queryUseSiteId: "use-optional",
      }),
    ]);
    expect(out.code).toMatch(/_\$mq\$[\w$]*\(face,\s*\.\.\.ids\)/);
    expect(out.code).toMatch(/_\$mq\$[\w$]*\?\.\(face,\s*\.\.\.ids\)/);
    expect(out.code).not.toMatch(/todos\s*(?:as|\?\.|\()/);
  });

  it("refuses a marked Identifier hidden behind a non-TypeScript callee wrapper", () => {
    const src = importedApp(
      "  const rows = createMemo(() => (0, todos)());\n  return <div>{rows()}</div>;",
    );
    const err = expectClientError(() =>
      transformApp(src, [
        managedPlan(src, "todos", {
          nth: 1,
          def: APP,
          bindingId: bindingIdOf(src, "todos"),
          queryUseSiteId: "use-sequence",
        }),
      ]),
    );
    expect(err.message).toMatch(/not the direct callee/);
  });

  it("refuses an invocation that disagrees with the enclosing imported computation", () => {
    const src = importedApp(
      "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
    );
    const err = expectClientError(() =>
      transformApp(src, [
        managedPlan(src, "todos()", {
          def: APP,
          bindingId: bindingIdOf(src, "todos"),
          invocation: "createProjection",
          queryUseSiteId: "use-wrong-invocation",
        }),
      ]),
    );
    expect(err.message).toMatch(/invocation.*does not match/);
  });

  it("rewrites duplicate identical calls by exact coordinates, not source order", () => {
    const src = importedApp(
      "  const first = createMemo(() => todos());\n  const second = createMemo(() => todos());\n  return <div>{first()}{second()}</div>;",
    );
    const bindingId = bindingIdOf(src, "todos");
    const out = transformApp(src, [
      managedPlan(src, "todos()", { nth: 0, def: APP, bindingId, queryUseSiteId: "use-a" }),
      managedPlan(src, "todos()", { nth: 1, def: APP, bindingId, queryUseSiteId: "use-b" }),
    ]);
    expect(out.code).toMatch(/const\s*\{[^}]*_\$managedQueryFactories[^}]*\}\s*=\s*client/);
    const useA = /const\s+(_\$mq\$[\w$]+)\s*=\s*_\$managedQueryFactories\["use-a"\]\(\)/u.exec(
      out.code,
    )?.[1];
    const useB = /const\s+(_\$mq\$[\w$]+)\s*=\s*_\$managedQueryFactories\["use-b"\]\(\)/u.exec(
      out.code,
    )?.[1];
    expect(useA).toBeDefined();
    expect(useB).toBeDefined();
    expect(useA).not.toBe(useB);
    expect(out.code).toContain(`createMemo(() => ${useA}())`);
    expect(out.code).toContain(`createMemo(() => ${useB}())`);
    expect(out.code).not.toMatch(/todos\s*\(\s*\)/);
  });

  it("hits the recorded calls when census order is reversed", () => {
    const src = importedApp(
      '  const first = createMemo(() => todos("a"));\n  const second = createMemo(() => todos("b"));\n  return <div>{first()}{second()}</div>;',
    );
    const bindingId = bindingIdOf(src, "todos");
    const out = transformApp(src, [
      managedPlan(src, 'todos("b")', { def: APP, bindingId, queryUseSiteId: "use-b" }),
      managedPlan(src, 'todos("a")', { def: APP, bindingId, queryUseSiteId: "use-a" }),
    ]);
    expect(out.code).toContain(JSON.stringify("use-a"));
    expect(out.code).toContain(JSON.stringify("use-b"));
    expect(out.code).toMatch(/_\$mq\$[\w$]*\("a"\)/);
    expect(out.code).toMatch(/_\$mq\$[\w$]*\("b"\)/);
    expect(out.code).not.toMatch(/todos\s*\(/);
  });

  it("rewrites a renamed import without walking barrels", () => {
    const src = [
      'import { todos as listTasks } from "./barrel";',
      'import { createMemo } from "solid-js";',
      "function App() {",
      "  const rows = createMemo(() => listTasks());",
      "  return <div>{rows()}</div>;",
      "}",
      "",
    ].join("\n");
    const bindingId = managedQueryImportBindingId({
      source: "./barrel",
      imported: "todos",
      local: "listTasks",
    });
    const out = transformApp(src, [
      managedPlan(src, "listTasks()", { def: APP, bindingId, queryUseSiteId: "use-list" }),
    ]);
    expect(out.code).toMatch(/_\$mq\$[\w$]*\(\)/);
    expect(out.code).not.toMatch(/listTasks\s*\(\s*\)/);
  });

  it("refuses a shadowed local that is not the census binding", () => {
    const src = importedApp(
      [
        "  const rows = createMemo(() => todos());",
        "  {",
        "    const todos = () => [];",
        "    const inner = createMemo(() => todos());",
        "    return inner;",
        "  }",
      ].join("\n"),
    );
    const bindingId = bindingIdOf(src, "todos");
    const err = expectClientError(() =>
      transformApp(src, [
        managedPlan(src, "todos()", { nth: 1, def: APP, bindingId, queryUseSiteId: "use-inner" }),
      ]),
    );
    expect(err.message).toMatch(/not the census binding/);
  });

  it("refuses an omitted sibling use of a managed binding", () => {
    const src = importedApp(
      "  const first = createMemo(() => todos());\n  const second = createMemo(() => todos());\n  return <div>{first()}{second()}</div>;",
    );
    const bindingId = bindingIdOf(src, "todos");
    const err = expectClientError(() =>
      transformApp(src, [
        managedPlan(src, "todos()", { nth: 0, def: APP, bindingId, queryUseSiteId: "use-a" }),
      ]),
    );
    expect(err.message).toMatch(/leftover managed query reference/);
  });

  it("preserves exact public query key metadata while rewriting the admitted read", () => {
    const src = importedApp(
      [
        "  const rows = createMemo(() => todos());",
        "  const routerKey = todos.key;",
        '  const cacheKey = todos.keyFor("a");',
        "  return <div data-key={routerKey + cacheKey}>{rows()}</div>;",
      ].join("\n"),
    );
    const out = transformApp(src, [
      managedPlan(src, "todos()", {
        def: APP,
        bindingId: bindingIdOf(src, "todos"),
        queryUseSiteId: "use-metadata",
      }),
    ]);
    expect(out.code).toMatch(/const routerKey = todos\.key/u);
    expect(out.code).toMatch(/const cacheKey = todos\.keyFor\("a"\)/u);
    expect(out.code).toMatch(/createMemo\(\(\) => _\$mq\$[\w$]*\(\)\)/u);
  });

  it.each([
    "const alias = todos;",
    "const keyFor = todos.keyFor;",
    "const escaped = todos.call(null);",
    "todos = (() => []) as typeof todos;",
    'todos.key = "forged";',
  ])("keeps non-metadata managed query references closed: %s", (extra) => {
    const src = importedApp(
      [
        "  const rows = createMemo(() => todos());",
        `  ${extra}`,
        "  return <div>{rows()}</div>;",
      ].join("\n"),
    );
    const err = expectClientError(() =>
      transformApp(src, [
        managedPlan(src, "todos()", {
          def: APP,
          bindingId: bindingIdOf(src, "todos"),
          queryUseSiteId: "use-closed-metadata",
        }),
      ]),
    );
    expect(err.message).toMatch(/leftover managed query reference/);
  });

  it("refuses a missing call marker", () => {
    const src = importedApp(
      "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
    );
    const plan = managedPlan(src, "todos()", { def: APP, bindingId: bindingIdOf(src, "todos") });
    const missing = {
      ...plan,
      printed: { ...plan.printed, startLine: 99, endLine: 99, startColumn: 1, endColumn: 8 },
    };
    const err = expectClientError(() => transformApp(src, [missing]));
    expect(err.message).toMatch(/no unique call marker/);
  });

  it("refuses a duplicate printed span at admit time through two identical plans", () => {
    const src = importedApp(
      "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
    );
    const plan = managedPlan(src, "todos()", {
      def: APP,
      bindingId: bindingIdOf(src, "todos"),
      queryUseSiteId: "use-a",
    });
    const dup = {
      ...plan,
      queryUseSiteId: "use-b",
      printed: { ...plan.printed, useSiteId: "use-b" },
    };
    const err = expectClientError(() => transformApp(src, [plan, dup]));
    expect(err.message).toMatch(
      /no unique call marker|leftover|consumed (?:a printed marker )?more than once/,
    );
  });

  it("refuses swapped call and value roles", () => {
    const src = importedApp("  const rows = createMemo(todos);\n  return <div>{rows()}</div>;");
    const plan = managedPlan(src, "todos", {
      nth: 1,
      def: APP,
      bindingId: bindingIdOf(src, "todos"),
      role: "call",
      queryUseSiteId: "use-value",
    });
    const err = expectClientError(() => transformApp(src, [plan]));
    expect(err.message).toMatch(/not the direct callee/);
  });

  it("refuses a value marker that is not in an admitted callback argument position", () => {
    const src = importedApp(
      "  const rows = createMemo(() => todos);\n  return <div>{rows()}</div>;",
    );
    const plan = managedPlan(src, "todos", {
      nth: 1,
      def: APP,
      bindingId: bindingIdOf(src, "todos"),
      role: "value",
      queryUseSiteId: "use-body",
    });
    const err = expectClientError(() => transformApp(src, [plan]));
    expect(err.message).toMatch(/admitted callback argument position/);
  });

  it("rewrites a zero-parameter value marker without forwarding Solid's computation argument", () => {
    const src = importedApp("  const rows = createMemo(todos);\n  return <div>{rows()}</div>;");
    const out = transformApp(src, [
      managedPlan(src, "todos", {
        nth: 1,
        def: APP,
        bindingId: bindingIdOf(src, "todos"),
        role: "value",
        queryUseSiteId: "use-cb",
      }),
    ]);
    expect(out.code).toMatch(/createMemo\(\(\)\s*=>\s*_\$mq\$[\w$]*\(\)\)/);
    expect(out.code).not.toMatch(/\.\.\.args/);
  });

  it("rewrites a parameterized value marker and forwards rest args", () => {
    const src = importedApp("  const rows = createMemo(todos);\n  return <div>{rows()}</div>;");
    const out = transformApp(src, [
      managedPlan(src, "todos", {
        nth: 1,
        def: APP,
        bindingId: bindingIdOf(src, "todos"),
        role: "value",
        queryUseSiteId: "use-cb",
        arguments: Object.freeze({ elements: Object.freeze([{ kind: "string" as const }]) }),
      }),
    ]);
    expect(out.code).toMatch(/\(\.\.\.args[\w$]*\)\s*=>/);
    expect(out.code).toMatch(/\.\.\.args[\w$]*/);
    expect(out.code).not.toMatch(/createMemo\(\s*todos\s*\)/);
  });

  it("rewrites a rest-only value marker and forwards Solid's computation argument", () => {
    const src = importedApp("  const rows = createMemo(todos);\n  return <div>{rows()}</div>;");
    const out = transformApp(src, [
      managedPlan(src, "todos", {
        nth: 1,
        def: APP,
        bindingId: bindingIdOf(src, "todos"),
        role: "value",
        queryUseSiteId: "use-cb",
        arguments: Object.freeze({
          elements: Object.freeze([]),
          rest: Object.freeze({ kind: "server-function-argument" as const }),
        }),
      }),
    ]);
    expect(out.code).toMatch(/\(\.\.\.args[\w$]*\)\s*=>/);
    expect(out.code).not.toMatch(/createMemo\(\(\)\s*=>/);
  });

  it("forwards call ABI arguments instead of dropping them", () => {
    const src = importedApp(
      '  const rows = createMemo(() => todos("a", userId));\n  return <div>{rows()}</div>;',
    );
    const out = transformApp(src, [
      managedPlan(src, 'todos("a", userId)', {
        def: APP,
        bindingId: bindingIdOf(src, "todos"),
        queryUseSiteId: "use-args",
      }),
    ]);
    expect(out.code).toMatch(/_\$mq\$[\w$]*\("a",\s*userId\)/);
  });

  it("chooses a managed-read local that misses authored occupancy", () => {
    const occupied = `_$mq$${declarationTag(APP)}`;
    const src = importedApp(
      [
        `  const ${occupied} = () => "author";`,
        "  const rows = createMemo(() => todos());",
        `  return <div>{rows()}{${occupied}()}</div>;`,
      ].join("\n"),
    );
    const out = transformApp(src, [
      managedPlan(src, "todos()", {
        def: APP,
        bindingId: bindingIdOf(src, "todos"),
        queryUseSiteId: "use-occupied",
      }),
    ]);
    expect(out.code).toContain(`const ${occupied} = () => "author"`);
    const generated =
      /const (_\$mq\$[\w$]+) = _\$managedQueryFactories\["use-occupied"\]\(\)/u.exec(out.code)?.[1];
    expect(generated).toBeDefined();
    expect(generated).not.toBe(occupied);
    expect(out.code).toContain(`createMemo(() => ${generated}())`);
  });

  it("rewrites a direct classified read", () => {
    const src = importedApp("  return <div>{todos()}</div>;");
    const out = transformApp(src, [
      managedPlan(src, "todos()", {
        def: APP,
        bindingId: bindingIdOf(src, "todos"),
        invocation: "direct",
        queryUseSiteId: "use-direct",
      }),
    ]);
    const generated = /const (_\$mq\$[\w$]+) = _\$managedQueryFactories\["use-direct"\]\(\)/u.exec(
      out.code,
    )?.[1];
    expect(generated).toBeDefined();
    expect(out.code).toContain(`<div>{${generated}()}</div>`);
    expect(out.code).not.toMatch(/\{todos\(\)\}/);
  });

  it("rewrites nested and conditional classified calls", () => {
    const src = importedApp(
      "  const nested = createMemo(() => createMemo(() => todos()));\n  const cond = createMemo(() => flag ? todos() : []);\n  return <div>{nested()}{cond()}</div>;",
    );
    const bindingId = bindingIdOf(src, "todos");
    const out = transformApp(src, [
      managedPlan(src, "todos()", { nth: 0, def: APP, bindingId, queryUseSiteId: "use-nested" }),
      managedPlan(src, "todos()", { nth: 1, def: APP, bindingId, queryUseSiteId: "use-cond" }),
    ]);
    expect(out.code).toContain(JSON.stringify("use-nested"));
    expect(out.code).toContain(JSON.stringify("use-cond"));
    expect(out.code).not.toMatch(/todos\s*\(\s*\)/);
  });

  it("keeps ordinary Router uses when no plans are injected", () => {
    const src = importedApp(
      "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
    );
    const out = transformApp(src, []);
    expect(out.code).not.toContain("openManagedQueryRead");
    expect(out.code).toMatch(/todos\s*\(\s*\)/);
  });

  it("refuses a value marker on a call span", () => {
    const src = importedApp(
      "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
    );
    const err = expectClientError(() =>
      transformApp(src, [
        managedPlan(src, "todos()", {
          def: APP,
          bindingId: bindingIdOf(src, "todos"),
          role: "value",
          queryUseSiteId: "use-wrong-role",
        }),
      ]),
    );
    expect(err.message).toMatch(/no unique value marker/);
  });

  it("refuses a marker that hits the wrong callee binding", () => {
    const src = importedApp(
      "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
    );
    const err = expectClientError(() =>
      transformApp(src, [
        managedPlan(src, "createMemo(() => todos())", {
          def: APP,
          bindingId: bindingIdOf(src, "todos"),
          queryUseSiteId: "use-extra",
        }),
      ]),
    );
    expect(err.message).toMatch(/not the census binding/);
  });
});

describe("native list compiler evidence", () => {
  it("observes a valid emitted descriptor and refuses one that differs from its selector", async () => {
    const output = await canonicalRunTaskList();
    const observed = observeCompiledDeclaration(TASK_LIST, output, DEF);
    expect(observed.siteTree).toBeDefined();
    const changed = output.code.replace('selectorPath: ["id"]', 'selectorPath: ["slug"]');
    expect(changed).not.toBe(output.code);
    expect(
      observeCompiledDeclaration(TASK_LIST, { ...output, code: changed }, DEF).siteTree,
    ).toBeUndefined();
  });
});

describe("signal origins in class field initializers", () => {
  it("never marks a createSignal in an instance or static field initializer transferable", () => {
    const source = `import { createSignal } from "solid-js";

function TaskList() {
  const [direct] = createSignal(0);
  class Counter {
    pair = createSignal(1);
    static shared = createSignal(2);
  }
  return <p>{direct()}</p>;
}
`;
    const declaration = Object.freeze({
      scope: "module" as const,
      modulePath: "app/main.tsx",
      localName: "TaskList",
    });
    // Statement rows are addressed by recorded start; the canonical printer records an indented
    // statement at column 1 of its line.
    const rows = [
      { line: 4, kind: "statement" as const },
      { line: 5, kind: "statement" as const },
    ].map((row, index) => ({
      ...row,
      contentId: `b3:${String(index + 1).repeat(32)}` as const,
    }));
    const out = runTransform(source, {
      authoredStatements: rows.map((row, index) =>
        Object.freeze({
          ref: Object.freeze({
            container: Object.freeze({ kind: "declaration" as const, declaration }),
            siteId: `st${index}`,
          }),
          contentId: row.contentId,
          kind: row.kind,
        }),
      ),
      nfIdOf: (line, column) => {
        const row = rows.find((candidate) => candidate.line === line);
        return row === undefined || column !== 1
          ? undefined
          : { id: row.contentId, startLine: line, startColumn: column };
      },
    });
    const { origins } = out.signalFacts;
    // Only the slot body's own creation is addressed through the first row; the class row
    // addresses both field creations.
    expect(origins).toHaveLength(3);
    expect(origins.filter((row) => row.transferable)).toHaveLength(1);
  });
});
