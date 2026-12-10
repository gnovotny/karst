import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { hashCanonicalId } from "@karst/crypto";
import { parseSync } from "@babel/core";
import {
  NATIVE_GENERATED_ROOT_PATH_V1,
  nativeGeneratedRootOwnerV1,
  normalizeProjectModules,
  printTopLevelDeclWithSites,
  type NormProject,
} from "@karst/nf-transform";
import {
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  admitNativeSolidDataOperationsArtifact,
  authoredSiteRoster,
  clientModuleUrl,
  releaseModuleUrl,
  nativeServerIdentitiesV1,
  nativeCallableKeyOf,
  nativeServerReferenceIdOf,
  nativeSolidDataOperationsOf,
  type AdmittedNativeSolidDataOperationsArtifact,
  type AuthoredDeclarationRef,
  type AuthoredElementHead,
  type AuthoredSiteRosterRow,
  type AuthoredSiteRoster,
} from "@karst/atlas";
import { createMemo, createRoot, flush, OBSERVE } from "solid-js";
import { beforeAll, describe, expect, it } from "vitest";

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";

import {
  ManagedResourceRegistry,
  type QueryOccurrenceResourcePort,
  type QueryOccurrenceRuntimePort,
} from "@karst/client-runtime";
import {
  createQueryRuntime,
  queryVersionId,
  type QueryBinding,
  type QueryContract,
  type QueryFailure,
  type QueryScopeId,
  type QueryState,
  type QueryStateListener,
} from "@karst/server-operation/query";
import { createFakeQueryHost } from "@karst/server-operation/query/testing/query-host";

import {
  CLIENT_COMPILE_CODE,
  CLIENT_INJECTED_BINDINGS,
  CLIENT_UNBOUND_TAG_CODE,
  ClientCompileError,
  ClientUnboundTagError,
  declarationTag,
  clientInputForRevision as clientInputForRevisionRaw,
  managedQueryImportBindingId,
  managedQueryModuleBindingId,
  planManagedQueryReads,
  type EmitRevisionInput,
  type NativeQueryUseSite,
  type NativeRouterQueryCensusInput,
  type NativeRouterTreeProjectionInput,
  type NfIdRecord,
  type PrintedAuthoredUseRecord,
  type SlotId,
} from "../src";
import { claimPartitionNativeInputsV1 } from "../src/compile/client-input";
import {
  createManagedQueryRead,
  managedQueryReadBinderFor,
  openManagedQueryRead,
  readManagedQuery,
  type ManagedQueryRead,
} from "../../client-runtime/src/image";
import { solidCatalogCanonicalKnowledge } from "@karst/catalog/solid-knowledge";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import { deriveNativeActiveKeyDelivery } from "../src/compile/native-active-key";
import {
  babelDuplicateBindingName,
  originalPositionFor,
  remapMapToFinal,
} from "../src/compile/emit-revision";
import {
  clientEnvironmentNamesV1,
  compileRevisionChunks as compileRevisionChunksCore,
  type EcosystemBundleBuilder,
} from "../src/compile/emit-revision-core";
import { emitRevision as emitRevisionWithAuthority } from "../src/compile/emit-revision";
import { linkedDelta } from "./linked-deltas";
import { mergeImports } from "../src/compile/import-merge";
import {
  frozenClientLibraryFixture,
  testEcosystemBundleBuilder,
} from "./frozen-client-library-fixture";
import { applyNameRemap } from "../src/compile/module-closure";
import { installClientExecution } from "../../client-runtime/src/image/install";
import { createServerIdentityCell } from "../../client-runtime/src/image/server-identities";
import { resolveSite, setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import {
  ADMITTED_SERVER_OPERATION_BINDER,
  ADMITTED_SERVER_OPERATION_BINDER_REFUSAL,
} from "../../client-runtime/src/image-shared/module-execution";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import {
  PUBLIC_ENVIRONMENT_GLOBAL,
  PUBLIC_ENVIRONMENT_READ,
  publicEnvironmentOf,
} from "@karst/nf-core/public-environment";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

/** `_$track` as a store with runtime tracking on injects it, observing nothing. */
const TRACK = () =>
  Object.freeze({ d: <T>(definition: T): T => definition, e: (): void => undefined });
const DEF = "app/main.tsx#TaskList";
const OTHER = "app/other.tsx#Other";
const TEST_INSTALLED_GRAPH_IDENTITY = `b3:${"1".repeat(32)}` as const;
let testLibrary: Awaited<ReturnType<typeof frozenClientLibraryFixture>>;
const testSchemaResolver: import("esbuild").Plugin = {
  name: "test-db-schema",
  setup(build) {
    build.onResolve({ filter: /^karst\/db\/schema$/ }, (args) => ({
      path: args.path,
      namespace: "test-db-schema",
    }));
    build.onLoad({ filter: /.*/, namespace: "test-db-schema" }, () => ({
      contents: "export const schemaMarker = true;\n",
      loader: "js",
    }));
  },
};
const buildEcosystemBundleUnbound = testEcosystemBundleBuilder(
  join(import.meta.dirname, ".."),
  TEST_INSTALLED_GRAPH_IDENTITY,
  [testSchemaResolver],
);
const testEcosystemBuilder = Object.defineProperties(
  async (options: Parameters<EcosystemBundleBuilder>[0]) => buildEcosystemBundleUnbound(options),
  {
    library: { get: () => testLibrary },
    installedGraphIdentity: { value: TEST_INSTALLED_GRAPH_IDENTITY },
  },
) as EcosystemBundleBuilder;

beforeAll(async () => {
  testLibrary = await frozenClientLibraryFixture();
});

const emitRevision = async (input: EmitRevisionInput | Promise<EmitRevisionInput>) =>
  emitRevisionWithAuthority(await canonicalizeInput(await input), testEcosystemBuilder);
const compileRevisionChunks = (input: EmitRevisionInput) =>
  canonicalizeInput(input).then((canonical) =>
    compileRevisionChunksCore(canonical, testLibrary, testEcosystemBuilder),
  );
const buildEcosystemBundle = (options: Parameters<typeof buildEcosystemBundleUnbound>[0]) =>
  buildEcosystemBundleUnbound({
    ...options,
    libraryUrl: options.libraryUrl ?? testLibrary.url,
    libraryHash: options.libraryHash ?? testLibrary.hash,
  });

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

function spanAt(
  source: string,
  start: number,
  length: number,
): Omit<PrintedAuthoredUseRecord, "useSiteId" | "role"> {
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

function printedDeclOf(project: NormProject, path: string, name: string): string {
  const file = project.files.find((row) => row.path === path);
  if (file === undefined) throw new Error(`missing file ${path}`);
  const node = file.nf.children.find((child) => child.atoms[0] === name);
  if (node === undefined) throw new Error(`missing decl ${path}#${name}`);
  return printTopLevelDeclWithSites(node, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS).text;
}

function ulSrc(name: string): string {
  return `function ${name}() {
  return <ul></ul>;
}
`;
}

function inputOf(
  declarations: EmitRevisionInput["declarations"],
  over: Partial<EmitRevisionInput> = {},
): EmitRevisionInput {
  return {
    projectId: "todo",
    declarations,
    entry: declarations[0]?.def ?? DEF,
    foreignSpecifiers: ["solid-js"],
    ...over,
  };
}

const OMIT_CANONICAL_ROSTER = new WeakSet<EmitRevisionInput>();

/**
 * Explicit escape hatch for fixtures whose subject is source that cannot enter
 * the canonical NF producer. These fixtures must refuse before valid JSX is
 * emitted; ordinary successful fixtures use the authenticated roster below.
 */
function inputWithoutCanonicalRoster(
  declarations: EmitRevisionInput["declarations"],
  over: Partial<EmitRevisionInput> = {},
): EmitRevisionInput {
  const input = inputOf(declarations, over);
  OMIT_CANONICAL_ROSTER.add(input);
  return input;
}

interface BelowAdmissionAuthoredSiteFact {
  readonly def: string;
  readonly marker: string;
  readonly nth?: number;
  readonly siteId: string;
  readonly head: AuthoredElementHead;
  /** Required when the fixture's nfIdOf cannot carry a canonical b3 id. */
  readonly contentId?: `b3:${string}`;
}

function componentHead(modulePath: string, localName: string): AuthoredElementHead {
  return {
    kind: "component",
    binding: { scope: "module", modulePath, localName },
  };
}

/**
 * Lower-level compiler fixtures outside the canonical NF subset declare their
 * own complete emission facts. Nothing is inferred from a parse failure: each
 * JSX occurrence, head, and site token is explicit at the call site.
 */
function withBelowAdmissionAuthoredSiteFacts(
  input: EmitRevisionInput,
  facts: readonly BelowAdmissionAuthoredSiteFact[],
): EmitRevisionInput {
  const encoder = new TextEncoder();
  const belowContentId = (seed: string): `b3:${string}` =>
    hashCanonicalId("b3:", encoder.encode(`emit-revision-below-admission:${seed}`));
  const factContentId = (fact: BelowAdmissionAuthoredSiteFact): `b3:${string}` => {
    const carried = fact.contentId;
    if (
      carried !== undefined &&
      carried.length === 3 + CANONICAL_DIGEST_HEX_LENGTH &&
      /^b3:[0-9a-f]+$/u.test(carried)
    ) {
      return carried;
    }
    return belowContentId(`${fact.def}:${fact.marker}:${fact.nth ?? 0}:${carried ?? ""}`);
  };
  const factsByDef = new Map<string, BelowAdmissionAuthoredSiteFact[]>();
  for (const fact of facts) {
    const rows = factsByDef.get(fact.def) ?? [];
    rows.push(fact);
    factsByDef.set(fact.def, rows);
  }
  type ModuleDeclarationRef = Extract<AuthoredDeclarationRef, { readonly scope: "module" }>;
  type ComponentDeclarationRef = Extract<AuthoredDeclarationRef, { readonly scope: "component" }>;
  const moduleRefs = new Map<string, ModuleDeclarationRef>();
  const componentRefs = new Map<string, ComponentDeclarationRef>();
  for (const declaration of input.declarations) {
    if (!factsByDef.has(declaration.def)) continue;
    const hash = declaration.def.lastIndexOf("#");
    moduleRefs.set(declaration.def, {
      scope: "module",
      modulePath: declaration.def.slice(0, hash),
      localName: declaration.def.slice(hash + 1),
    });
  }
  for (const fact of facts) {
    if (fact.head.kind !== "component") continue;
    const binding = fact.head.binding;
    if (binding.scope === "module") {
      moduleRefs.set(`${binding.modulePath}#${binding.localName}`, binding);
    } else {
      componentRefs.set(
        `${binding.modulePath}#${binding.componentName}#${binding.localName}`,
        binding,
      );
      moduleRefs.set(`${binding.modulePath}#${binding.componentName}`, {
        scope: "module",
        modulePath: binding.modulePath,
        localName: binding.componentName,
      });
    }
  }
  const refsByModule = new Map<string, ModuleDeclarationRef[]>();
  for (const ref of moduleRefs.values()) {
    const moduleRefs = refsByModule.get(ref.modulePath) ?? [];
    moduleRefs.push(ref);
    refsByModule.set(ref.modulePath, moduleRefs);
  }
  const rootRows = new Map<string, AuthoredSiteRosterRow>();
  const rootPaths = new Map<
    string,
    readonly [{ parentKind: "Module"; role: "statement"; index: number }]
  >();
  for (const [modulePath, moduleRefs] of refsByModule) {
    moduleRefs.sort((left, right) => left.localName.localeCompare(right.localName));
    moduleRefs.forEach((ref, index) => {
      const declarationKey = `${ref.modulePath}#${ref.localName}`;
      const occurrencePath = [{ parentKind: "Module", role: "statement", index }] as const;
      const row: AuthoredSiteRosterRow = {
        kind: "declaration",
        ref: {
          container: { kind: "module", modulePath },
          siteId: `s${index}`,
        },
        sourceParent: null,
        occurrencePath,
        contentId: belowContentId(`declaration:${declarationKey}`),
        span: { start: 0, end: 1 },
        nfKind: "ComponentDecl",
        declarations: [ref],
      };
      rootRows.set(declarationKey, row);
      rootPaths.set(declarationKey, occurrencePath);
    });
  }
  const localRows = new Map<string, AuthoredSiteRosterRow>();
  const localCountByOwner = new Map<string, number>();
  const refsByOwner = new Map<string, ComponentDeclarationRef[]>();
  for (const ref of componentRefs.values()) {
    const ownerKey = `${ref.modulePath}#${ref.componentName}`;
    const ownerRefs = refsByOwner.get(ownerKey) ?? [];
    ownerRefs.push(ref);
    refsByOwner.set(ownerKey, ownerRefs);
  }
  for (const [ownerKey, ownerRefs] of refsByOwner) {
    const owner = moduleRefs.get(ownerKey);
    const ownerRoot = rootRows.get(ownerKey);
    const ownerRootPath = rootPaths.get(ownerKey);
    if (owner === undefined || ownerRoot === undefined || ownerRootPath === undefined) {
      throw new Error(`missing component-local declaration owner ${ownerKey}`);
    }
    ownerRefs.sort((left, right) => left.localName.localeCompare(right.localName));
    ownerRefs.forEach((ref, index) => {
      const occurrencePath = [
        ...ownerRootPath,
        { parentKind: "ComponentDecl", role: "body", index: 0 },
        { parentKind: "Block", role: "statement", index },
      ] as const;
      localRows.set(`${ownerKey}#${ref.localName}`, {
        kind: "declaration",
        ref: {
          container: { kind: "declaration", declaration: owner },
          siteId: `s${index}`,
        },
        sourceParent: ownerRoot.ref,
        occurrencePath,
        contentId: belowContentId(`component-declaration:${ownerKey}#${ref.localName}`),
        span: { start: 0, end: 1 },
        nfKind: "FuncDecl",
        declarations: [ref],
      });
    });
    localCountByOwner.set(ownerKey, ownerRefs.length);
  }
  const factRows = new Map<
    BelowAdmissionAuthoredSiteFact,
    {
      readonly row: Extract<AuthoredSiteRosterRow, { kind: "element" }>;
      readonly contentId: `b3:${string}`;
    }
  >();
  for (const [def, declared] of factsByDef) {
    const declaration = moduleRefs.get(def);
    if (declaration === undefined) throw new Error(`missing below-admission declaration ${def}`);
    const root = rootRows.get(def);
    const rootPath = rootPaths.get(def);
    if (root === undefined || rootPath === undefined) throw new Error(`missing roster root ${def}`);
    const source = input.declarations.find((candidate) => candidate.def === def)?.source;
    if (source === undefined)
      throw new Error(`below-admission authored-site fact names missing declaration ${def}`);
    const ordered = declared
      .map((fact) => ({ fact, offset: nthIndex(source, fact.marker, fact.nth ?? 0) }))
      .sort((left, right) => left.offset - right.offset);
    const localCount = localCountByOwner.get(def) ?? 0;
    ordered.forEach(({ fact, offset }, index) => {
      const occurrencePath = [
        ...rootPath,
        { parentKind: "ComponentDecl", role: "body", index: 0 },
        { parentKind: "Block", role: "statement", index: localCount },
        { parentKind: "Return", role: "value", index: 0 },
        { parentKind: "Element", role: "content", index },
      ] as const;
      const contentId = factContentId(fact);
      factRows.set(fact, {
        contentId,
        row: {
          kind: "element",
          ref: {
            container: { kind: "declaration", declaration },
            siteId: `s${localCount + index}`,
          },
          sourceParent: root.ref,
          occurrencePath,
          contentId,
          span: { start: offset, end: offset + fact.marker.length },
          head: fact.head,
          syntacticParent: null,
          attributes: { literal: [], nonLiteral: false },
          childPath: occurrencePath.slice(rootPath.length),
        },
      });
    });
  }
  const roster = authoredSiteRoster({
    revision: 1,
    head: {
      sessionId: "emit-revision-below-admission",
      walEpoch: "emit-revision-below-admission-v1",
      seq: 0,
      projectId: `npr2_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    },
    rows: Object.freeze([
      ...rootRows.values(),
      ...localRows.values(),
      ...[...factRows.values()].map(({ row }) => row),
    ]),
  });
  const consumedDefs = new Set<string>();
  const declarations = input.declarations.map((declaration) => {
    const declared = factsByDef.get(declaration.def);
    if (declared === undefined) return declaration;
    consumedDefs.add(declaration.def);
    const exactStarts = new Map<string, `b3:${string}`>();
    const authoredSites = declared.map((fact) => {
      const offset = nthIndex(declaration.source, fact.marker, fact.nth ?? 0);
      const position = lineColOf(declaration.source, offset);
      const row = factRows.get(fact);
      if (row === undefined)
        throw new Error(`missing roster row for ${declaration.def}:${fact.marker}`);
      const contentId = row.contentId;
      exactStarts.set(`${position.line}:${position.column}`, contentId);
      return Object.freeze({
        ref: row.row.ref,
        contentId,
        head: fact.head,
      });
    });
    return {
      ...declaration,
      authoredSites: Object.freeze(authoredSites),
      nfIdOf: (line: number, column: number) => {
        const contentId = exactStarts.get(`${line}:${column}`);
        return contentId === undefined
          ? declaration.nfIdOf(line, column)
          : { id: contentId, startLine: line, startColumn: column };
      },
    };
  });
  for (const fact of facts) {
    if (!consumedDefs.has(fact.def)) {
      throw new Error(`below-admission authored-site fact names missing declaration ${fact.def}`);
    }
  }
  return {
    ...input,
    declarations,
    authoredSiteRoster: roster,
  };
}

function belowAdmissionSiteInputOf(
  declarations: EmitRevisionInput["declarations"],
  facts: readonly BelowAdmissionAuthoredSiteFact[],
  over: Partial<EmitRevisionInput> = {},
): EmitRevisionInput {
  return withBelowAdmissionAuthoredSiteFacts(inputOf(declarations, over), facts);
}

/** These lower-level coordinate fixtures use identical printed and authored text. */
function belowAdmissionIdentityOrigins(
  def: string,
  source: string,
): EmitRevisionInput["sourceOrigins"] {
  return new Map([
    [
      def,
      {
        canonicalSource: source,
        source: {
          path: def.slice(0, def.lastIndexOf("#")),
          text: source,
          fingerprint: createHash("sha256").update(source).digest("hex"),
        },
        // Each UTF-16 offset is an explicit identity anchor, so transformed columns
        // can be checked without borrowing the canonical NF producer's origins.
        spans: Array.from({ length: source.length }, (_, offset) => ({
          generatedStart: offset,
          generatedEnd: offset + 1,
          authoredStart: offset,
          authoredEnd: offset + 1,
          occurrencePath: `fixture:${offset}`,
        })),
        generatedRanges: [],
      },
    ],
  ]);
}

function lineColumnAtOffset(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  for (let index = 0; index < offset; index += 1) {
    if (source[index] === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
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

/**
 * Build direct compiler fixtures from the same normalized source that issues
 * the canonical roster. The fixture still controls its declaration metadata,
 * but JSX site ids and exact-start lookup records come only from the producer.
 */
async function canonicalInputOf(
  declarations: EmitRevisionInput["declarations"],
  over: Partial<EmitRevisionInput> = {},
): Promise<EmitRevisionInput> {
  const byPath = new Map<
    string,
    Array<{ declaration: EmitRevisionInput["declarations"][number]; source: string }>
  >();
  for (const declaration of declarations) {
    const path = declaration.def.slice(0, declaration.def.indexOf("#"));
    const bucket = byPath.get(path) ?? [];
    bucket.push({ declaration, source: declaration.source });
    byPath.set(path, bucket);
  }
  const files = [...byPath.entries()].map(([path, parts]) => ({
    path,
    source: parts.map((part) => part.source).join("\n"),
  }));
  const derived = await deriveProject(files, {
    routing: undefined,
    ...canonicalDeriveOptions(files),
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(
    derived,
    Object.freeze({
      sessionId: "emit-revision-test",
      walEpoch: "emit-revision-test-v1",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
  );
  const rows = roster.rows;
  const segments = new Map<
    string,
    Array<{
      readonly declaration: EmitRevisionInput["declarations"][number];
      readonly source: string;
      readonly start: number;
    }>
  >();
  for (const [path, parts] of byPath) {
    let start = 0;
    const pathSegments = [] as Array<{
      readonly declaration: EmitRevisionInput["declarations"][number];
      readonly source: string;
      readonly start: number;
    }>;
    for (const part of parts) {
      pathSegments.push({ ...part, start });
      start += part.source.length + 1;
    }
    segments.set(path, pathSegments);
  }

  const withRoster = declarations.map((declaration) => {
    const path = declaration.def.slice(0, declaration.def.indexOf("#"));
    const segment = segments.get(path)?.find((candidate) => candidate.declaration === declaration);
    const authoredSites = rows.flatMap((row) => {
      if (row.kind !== "element" || row.ref.container.kind !== "declaration") return [];
      const owner = row.ref.container.declaration;
      if (`${owner.modulePath}#${owner.localName}` !== declaration.def) return [];
      return [
        Object.freeze({
          ref: row.ref,
          contentId: row.contentId,
          head: row.head,
        }),
      ];
    });
    if (segment === undefined)
      throw new Error(`missing canonical source segment for ${declaration.def}`);
    const exactStarts = new Map<string, NfIdRecord>();
    for (const row of rows) {
      if (row.kind !== "element") continue;
      if (row.ref.container.kind !== "declaration") continue;
      if (
        `${row.ref.container.declaration.modulePath}#${row.ref.container.declaration.localName}` !==
        declaration.def
      )
        continue;
      const localOffset = row.span.start - segment.start;
      if (localOffset < 0 || localOffset >= segment.source.length) continue;
      const position = lineColumnAtOffset(segment.source, localOffset);
      exactStarts.set(`${position.line}:${position.column}`, {
        id: row.contentId,
        startLine: position.line,
        startColumn: position.column,
      });
    }
    return {
      ...declaration,
      authoredSites: Object.freeze(authoredSites),
      nfIdOf: (line: number, column: number) =>
        exactStarts.get(`${line}:${column}`) ?? declaration.nfIdOf(line, column),
    };
  });
  return inputOf(withRoster, { ...over, authoredSiteRoster: roster });
}

async function canonicalizeInput(input: EmitRevisionInput): Promise<EmitRevisionInput> {
  if (OMIT_CANONICAL_ROSTER.has(input)) return input;
  if (
    !input.declarations.some(
      (declaration) =>
        declaration.authoredSites === undefined &&
        declaration.source.includes("<") &&
        !declaration.def.endsWith("#<module-scope>"),
    )
  ) {
    return input;
  }
  const { declarations, ...over } = input;
  return canonicalInputOf(declarations, over);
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

function parseModule(code: string): void {
  const ast = parseSync(code, {
    babelrc: false,
    configFile: false,
    sourceType: "module",
    filename: "cold.js",
    parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
  });
  expect(ast, "emitted module must parse").not.toBeNull();
}

function importSources(code: string): string[] {
  const ast = parseSync(code, {
    babelrc: false,
    configFile: false,
    sourceType: "module",
    filename: "imports.js",
    parserOpts: { sourceType: "module" },
  });
  if (ast == null) throw new Error("parse failed");
  const out: string[] = [];
  for (const stmt of ast.program.body) {
    if (stmt.type === "ImportDeclaration") out.push(stmt.source.value);
  }
  return out;
}

function parseModuleAst(code: string, filename: string) {
  const ast = parseSync(code, {
    babelrc: false,
    configFile: false,
    sourceType: "module",
    filename,
    parserOpts: { sourceType: "module" },
  });
  if (ast == null) throw new Error(`parse failed: ${filename}`);
  return ast;
}

function exportedNames(code: string): Set<string> {
  const names = new Set<string>();
  for (const stmt of parseModuleAst(code, "exports.js").program.body) {
    if (stmt.type !== "ExportNamedDeclaration") continue;
    for (const spec of stmt.specifiers) {
      if (spec.type !== "ExportSpecifier") continue;
      names.add(spec.exported.type === "Identifier" ? spec.exported.name : spec.exported.value);
    }
    const decl = stmt.declaration;
    if (decl?.type === "FunctionDeclaration" && decl.id) names.add(decl.id.name);
    if (decl?.type === "ClassDeclaration" && decl.id) names.add(decl.id.name);
    if (decl?.type === "VariableDeclaration") {
      for (const d of decl.declarations) {
        if (d.id.type === "Identifier") names.add(d.id.name);
      }
    }
  }
  return names;
}

const VEHICLE = { admitsVehicleSpecifier: () => true };
const PROJECT_AUTHORED_SITE_ROSTERS = new WeakMap<object, AuthoredSiteRoster>();
const PROJECTS_WITHOUT_CANONICAL_ROSTER = new WeakSet<object>();

function clientInputForRevision(
  input: Parameters<typeof clientInputForRevisionRaw>[0],
): ReturnType<typeof clientInputForRevisionRaw> {
  const roster = PROJECT_AUTHORED_SITE_ROSTERS.get(input.project);
  const result = clientInputForRevisionRaw({
    ...input,
    ...(roster === undefined ? {} : { authoredSiteRoster: roster }),
  });
  if (result !== undefined && PROJECTS_WITHOUT_CANONICAL_ROSTER.has(input.project)) {
    OMIT_CANONICAL_ROSTER.add(result);
  }
  return result;
}

async function projectOf(
  files: ReadonlyArray<{ readonly path: string; readonly source: string }>,
  options: {
    readonly belowAdmissionWithoutCanonicalRoster?: true;
    readonly autoRepair?: boolean;
  } = {},
) {
  const sources = [...files];
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...VEHICLE,
    ...(options.autoRepair === undefined ? {} : { autoRepair: options.autoRepair }),
  });
  if (options.belowAdmissionWithoutCanonicalRoster !== true) {
    const derived = await deriveProject(sources, {
      routing: undefined,
      ...canonicalDeriveOptions(sources),
      ...(options.autoRepair === undefined ? {} : { autoRepair: options.autoRepair }),
    });
    PROJECT_AUTHORED_SITE_ROSTERS.set(
      project,
      deriveAuthenticatedAuthoredSiteRoster(
        derived,
        Object.freeze({
          sessionId: "emit-revision-test",
          walEpoch: "emit-revision-test-v1",
          seq: 0,
          projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        }),
      ),
    );
  } else {
    PROJECTS_WITHOUT_CANONICAL_ROSTER.add(project);
  }
  return project;
}

async function emitProject(
  files: ReadonlyArray<{ readonly path: string; readonly source: string }>,
  projectId = "todo",
  extra: {
    readonly nativeRouterQueries?: NativeRouterQueryCensusInput;
    readonly nativeRouterTree?: NativeRouterTreeProjectionInput;
    readonly nativeSolidDataOperations?: AdmittedNativeSolidDataOperationsArtifact;
    readonly belowAdmissionSiteFacts?: readonly BelowAdmissionAuthoredSiteFact[];
    readonly autoRepair?: boolean;
  } = {},
) {
  const { belowAdmissionSiteFacts, autoRepair, ...clientExtra } = extra;
  const project = await projectOf(files, {
    ...(belowAdmissionSiteFacts === undefined
      ? {}
      : { belowAdmissionWithoutCanonicalRoster: true as const }),
    ...(autoRepair === undefined ? {} : { autoRepair }),
  });
  const rawInput = clientInputForRevision({
    routing: undefined,
    project,
    projectId,
    ...clientExtra,
  });
  const input =
    belowAdmissionSiteFacts === undefined
      ? rawInput
      : withBelowAdmissionAuthoredSiteFacts(rawInput, belowAdmissionSiteFacts);
  if (input === undefined) throw new Error("clientInputForRevision returned undefined");
  const out = await emitRevision(input);
  const code = new TextDecoder().decode(out.cold.bytes);
  return { input, out, code };
}

/**
 * The differential fixture revisions, emitted once per file: the differential cases only read them,
 * and each emit is a full normalize, derive and compile of the fixture.
 */
const differentialRevisions = new Map<string, ReturnType<typeof emitProject>>();
function emitDifferentialRevision(
  name: "main.tsx" | "main.v2.tsx" | "main.v3.tsx",
): ReturnType<typeof emitProject> {
  let emitted = differentialRevisions.get(name);
  if (emitted === undefined) {
    const source = readFileSync(
      join(import.meta.dirname, "differential/fixture", name),
      "utf8",
    ).replaceAll("karst/catalog", "@solidjs/router");
    emitted = emitProject([{ path: "app/main.tsx", source }]);
    differentialRevisions.set(name, emitted);
  }
  return emitted;
}

function evaluateCold(code: string): void {
  const ast = parseModuleAst(code, "eval-imports.js");
  const sandbox: Record<string, unknown> = {
    IntersectionObserver: class IntersectionObserver {
      observe(): void {}
      disconnect(): void {}
      unobserve(): void {}
    },
    Error,
    Object,
    Array,
    console,
  };
  const cuts: { start: number; end: number; text: string }[] = [];
  for (const stmt of ast.program.body) {
    if (stmt.start == null || stmt.end == null) continue;
    if (stmt.type === "ImportDeclaration") {
      for (const spec of stmt.specifiers) {
        if (
          spec.type !== "ImportSpecifier" &&
          spec.type !== "ImportDefaultSpecifier" &&
          spec.type !== "ImportNamespaceSpecifier"
        ) {
          continue;
        }
        const local = spec.local.name;
        sandbox[local] = /template/i.test(local) ? () => () => ({}) : () => {};
      }
      cuts.push({ start: stmt.start, end: stmt.end, text: "" });
      continue;
    }
    if (stmt.type === "ExportDefaultDeclaration") {
      cuts.push({
        start: stmt.start,
        end: stmt.start + "export default".length,
        text: "const __entry =",
      });
      continue;
    }
    if (stmt.type === "ExportNamedDeclaration" && stmt.declaration) {
      cuts.push({ start: stmt.start, end: stmt.start + "export ".length, text: "" });
    }
  }
  let body = code;
  for (const cut of [...cuts].sort((a, b) => b.start - a.start)) {
    body = `${body.slice(0, cut.start)}${cut.text}${body.slice(cut.end)}`;
  }
  runInNewContext(body, sandbox);
}

function importedNameOf(spec: {
  type: string;
  imported?: { type: string; name?: string; value?: string };
  local: { name: string };
}): string {
  if (spec.type !== "ImportSpecifier" || spec.imported === undefined) return spec.local.name;
  return spec.imported.type === "Identifier"
    ? (spec.imported.name ?? spec.local.name)
    : (spec.imported.value ?? spec.local.name);
}

function dataModule(source: string): string {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;
}

/** Real ESM evaluation. data: URLs keep Vitest from rewriting the module. */
function rewriteImportsToDataUrls(code: string, filename: string): string {
  const ast = parseModuleAst(code, filename);
  const stubs = new Map<string, string>();
  for (const stmt of ast.program.body) {
    if (stmt.type !== "ImportDeclaration") continue;
    if (stubs.has(stmt.source.value)) continue;
    const lines: string[] = [];
    for (const spec of stmt.specifiers) {
      const name = importedNameOf(spec);
      lines.push(
        /template/i.test(name)
          ? `export const ${name} = () => () => ({});`
          : `export const ${name} = () => {};`,
      );
    }
    stubs.set(stmt.source.value, dataModule(lines.length > 0 ? lines.join("\n") : "export {}"));
  }
  const cuts: { start: number; end: number; text: string }[] = [];
  for (const stmt of ast.program.body) {
    if (stmt.type !== "ImportDeclaration") continue;
    if (stmt.source.start == null || stmt.source.end == null) continue;
    const href = stubs.get(stmt.source.value);
    if (href === undefined) continue;
    cuts.push({ start: stmt.source.start, end: stmt.source.end, text: JSON.stringify(href) });
  }
  let rewritten = code;
  for (const cut of [...cuts].sort((a, b) => b.start - a.start)) {
    rewritten = `${rewritten.slice(0, cut.start)}${cut.text}${rewritten.slice(cut.end)}`;
  }
  return rewritten;
}

/** Real ESM evaluation. data: URLs keep Vitest from rewriting the module. */
async function evaluateAsEsm(code: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await import(dataModule(rewriteImportsToDataUrls(code, "esm-eval.js")));
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
    };
  }
}

/** Evaluate the emitted browser module graph with its real named exports. */
async function importEmittedColdGraph(
  emitted: Awaited<ReturnType<typeof emitRevision>>,
): Promise<Record<string, unknown>> {
  const directory = mkdtempSync(join(tmpdir(), "client-emitted-graph-"));
  const byUrl = new Map(
    [
      emitted.library,
      ...(emitted.ecosystem === undefined ? [] : [emitted.ecosystem]),
      ...emitted.dynamicModules,
      emitted.cold,
    ].map((module) => [module.url, module]),
  );
  const modules = [...byUrl.values()];
  const localByUrl = new Map(
    modules.map((module) => [module.url, `./${module.url.slice(module.url.lastIndexOf("/") + 1)}`]),
  );
  try {
    for (const module of modules) {
      let source = new TextDecoder().decode(module.bytes);
      for (const [url, local] of localByUrl) {
        source = source.replaceAll(JSON.stringify(url), JSON.stringify(local));
      }
      writeFileSync(join(directory, localByUrl.get(module.url)!.slice(2)), source);
    }
    writeFileSync(join(directory, "package.json"), '{"type":"module"}\n');
    const cold = join(directory, localByUrl.get(emitted.cold.url)!.slice(2));
    return (await import(pathToFileURL(cold).href)) as Record<string, unknown>;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function rewriteImportsForRender(code: string): string {
  const ast = parseModuleAst(code, "render-imports.js");
  const stubs = new Map<string, string>();
  for (const stmt of ast.program.body) {
    if (stmt.type !== "ImportDeclaration") continue;
    if (stubs.has(stmt.source.value)) continue;
    const lines: string[] = [];
    for (const spec of stmt.specifiers) {
      const name = importedNameOf(spec);
      if (/template/i.test(name)) {
        lines.push(`export const ${name} = () => () => ({});`);
      } else if (name === "getNextElement") {
        lines.push(`export const ${name} = (template) => template(true);`);
      } else if (name === "scope") {
        lines.push(`export const ${name} = (fn) => { fn.$s = true; return fn; };`);
      } else if (name === "createComponent") {
        lines.push(`export const ${name} = (c, p) => ({ c, p });`);
      } else if (name === "Button") {
        lines.push(`export const ${name} = "CATALOG_BUTTON";`);
      } else if (name === "createSignal") {
        lines.push(
          `export function ${name}(init) { let v = init; return [() => v, (n) => { v = typeof n === "function" ? n(v) : n; }]; }`,
        );
      } else if (name === "createMemo") {
        lines.push(
          `export function ${name}(fn) { return typeof fn === "function" ? fn : () => fn; }`,
        );
      } else if (name === "createEffect") {
        lines.push(`export function ${name}(fn) { if (typeof fn === "function") fn(); }`);
      } else {
        lines.push(`export const ${name} = () => {};`);
      }
    }
    stubs.set(stmt.source.value, dataModule(lines.length > 0 ? lines.join("\n") : "export {}"));
  }
  const cuts: { start: number; end: number; text: string }[] = [];
  for (const stmt of ast.program.body) {
    if (stmt.type !== "ImportDeclaration") continue;
    if (stmt.source.start == null || stmt.source.end == null) continue;
    const href = stubs.get(stmt.source.value);
    if (href === undefined) continue;
    cuts.push({ start: stmt.source.start, end: stmt.source.end, text: JSON.stringify(href) });
  }
  let rewritten = code;
  for (const cut of [...cuts].sort((a, b) => b.start - a.start)) {
    rewritten = `${rewritten.slice(0, cut.start)}${cut.text}${rewritten.slice(cut.end)}`;
  }
  return rewritten;
}

/**
 * The render stub returns `{ c, p }` without reading Solid getters. A planted
 * throw in `when` / children only fires when those getters run.
 */
function forceReturnedTree(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) forceReturnedTree(item);
    return;
  }
  if (value === null || typeof value !== "object") return;
  const rec = value as { p?: Record<string, unknown> };
  if (rec.p === undefined || rec.p === null || typeof rec.p !== "object") return;
  for (const key of Object.keys(rec.p)) {
    const got = rec.p[key];
    if (typeof got === "function") forceReturnedTree(got());
    else forceReturnedTree(got);
  }
}

function spanContains(
  span: readonly [number, number, number, number],
  line: number,
  column: number,
): boolean {
  const [startLine, startCol, endLine, endCol] = span;
  if (line < startLine || line > endLine) return false;
  if (line === startLine && column < startCol) return false;
  if (line === endLine && column > endCol) return false;
  return true;
}

/** Import the cold module as real ESM, invoke the wrap, then expose its registered bodies. */
async function installDefinedFromEsm(
  code: string,
): Promise<(id: string, props: unknown) => unknown> {
  const defined = new Map<string, unknown>();
  const client = {
    _$at: (target: unknown) => target,
    _$define: (slot: string, body: unknown) => {
      defined.set(slot, body);
    },
    // A direct call runs the slot's current definition as a plain function.
    _$ref: (slot: string, mode?: "call") =>
      mode === "call"
        ? (...args: unknown[]) => (defined.get(slot) as (...values: unknown[]) => unknown)(...args)
        : slot,
    _$sites: () => undefined,
    _$origin: (_declarationSlot: string, _originId: string, pair: unknown) => pair,
    _$track: TRACK,
  };
  const mod = (await import(dataModule(rewriteImportsForRender(code)))) as {
    default: (injected: typeof client) => void;
  };
  mod.default(client);
  return (id, props) => {
    const body = defined.get(id);
    if (typeof body !== "function") {
      throw new Error(`no function defined for ${id}; defined=${[...defined.keys()].join(",")}`);
    }
    return (body as (next: unknown) => unknown)(props);
  };
}

/** Import the cold module as real ESM, invoke the wrap, then call one `_$define` body. */
async function invokeDefinedFromEsm(code: string, id: string, props: unknown): Promise<unknown> {
  const invoke = await installDefinedFromEsm(code);
  return invoke(id, props);
}

/**
 * Real ESM evaluation whose library stubs invoke what they receive and
 * count createEffect / createMemo. A no-op stub has masked a remapped
 * throw in this client before.
 */
async function invokeWithInvokingStubs(
  code: string,
  id: string,
  props: unknown,
): Promise<
  | {
      ok: true;
      inserted: unknown[];
      atCalls: unknown[][];
      defineCalls: unknown[][];
      sitesCalls: unknown[][];
      value: unknown;
    }
  | {
      ok: false;
      error: string;
      inserted: unknown[];
      atCalls: unknown[][];
      defineCalls: unknown[][];
      sitesCalls: unknown[][];
    }
> {
  const ast = parseModuleAst(code, "invoke-stubs.js");
  const stubs = new Map<string, string>();
  for (const stmt of ast.program.body) {
    if (stmt.type !== "ImportDeclaration") continue;
    if (stubs.has(stmt.source.value)) continue;
    const lines: string[] = [
      `export const __stubId = ${JSON.stringify(`${stmt.source.value}:${crypto.randomUUID()}`)};`,
      "export const inserted = [];",
    ];
    const seen = new Set<string>();
    for (const spec of stmt.specifiers) {
      const name = importedNameOf(spec);
      if (seen.has(name)) continue;
      seen.add(name);
      if (/template/i.test(name)) {
        lines.push(`export const ${name} = () => () => ({});`);
      } else if (name === "getNextElement") {
        lines.push(`export const ${name} = (template) => template(true);`);
      } else if (name === "scope") {
        lines.push(`export const ${name} = (fn) => { fn.$s = true; return fn; };`);
      } else if (name === "createComponent") {
        lines.push(`export const ${name} = (c, p) => ({ c, p });`);
      } else if (name === "insert") {
        lines.push(
          `export function ${name}(el, x) { inserted.push(typeof x === "function" ? x() : x); }`,
        );
      } else if (name === "createMemo") {
        lines.push(`export function ${name}(fn) { return fn(); }`);
      } else if (name === "createSignal") {
        lines.push(
          `export function ${name}(init) { let v = init; return [() => v, (n) => { v = typeof n === "function" ? n(v) : n; }]; }`,
        );
      } else {
        lines.push(`export const ${name} = () => {};`);
      }
    }
    stubs.set(stmt.source.value, dataModule(lines.join("\n")));
  }
  const cuts: { start: number; end: number; text: string }[] = [];
  for (const stmt of ast.program.body) {
    if (stmt.type !== "ImportDeclaration") continue;
    if (stmt.source.start == null || stmt.source.end == null) continue;
    const href = stubs.get(stmt.source.value);
    if (href === undefined) continue;
    cuts.push({ start: stmt.source.start, end: stmt.source.end, text: JSON.stringify(href) });
  }
  let rewritten = code;
  for (const cut of [...cuts].sort((a, b) => b.start - a.start)) {
    rewritten = `${rewritten.slice(0, cut.start)}${cut.text}${rewritten.slice(cut.end)}`;
  }
  const defined = new Map<string, unknown>();
  const atCalls: unknown[][] = [];
  const defineCalls: unknown[][] = [];
  const sitesCalls: unknown[][] = [];
  const client = {
    _$at: (...args: unknown[]) => {
      atCalls.push(args);
      return { __clientAt: true, target: args[0], site: args[1], kind: args[2] };
    },
    _$define: (slot: string, body: unknown) => {
      defineCalls.push([slot, body]);
      defined.set(slot, body);
    },
    // Module-scope units export a record factory: _$ref(slot)({})() yields the bindings.
    _$ref: (slot: string) =>
      slot.endsWith("#<module-scope>") ? () => () => (defined.get(slot) as () => unknown)() : slot,
    _$sites: (...args: unknown[]) => {
      sitesCalls.push(args);
    },
    _$origin: (_declarationSlot: string, _originId: string, pair: unknown) => pair,
    _$track: TRACK,
  };
  try {
    const mod = (await import(dataModule(rewritten))) as {
      default: (injected: typeof client) => void;
    };
    mod.default(client);
    const body = defined.get(id);
    if (typeof body !== "function") {
      throw new Error(`no function defined for ${id}; defined=${[...defined.keys()].join(",")}`);
    }
    const value = (body as (next: unknown) => unknown)(props);
    const inserted: unknown[] = [];
    for (const href of stubs.values()) {
      const stub = (await import(href)) as { inserted?: unknown[] };
      if (Array.isArray(stub.inserted)) inserted.push(...stub.inserted);
    }
    return {
      ok: true,
      inserted,
      atCalls,
      defineCalls,
      sitesCalls,
      value,
    };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
      inserted: [],
      atCalls,
      defineCalls,
      sitesCalls,
    };
  }
}

/** Real ESM evaluation that records `_$define` and the value each component returns. */
async function renderDefinedFromEsm(code: string): Promise<{
  readonly defined: Map<string, unknown>;
  readonly rendered: Map<string, unknown>;
}> {
  const defined = new Map<string, unknown>();
  const client = {
    _$at: (target: unknown) => target,
    _$define: (id: string, body: unknown) => {
      defined.set(id, body);
    },
    _$ref: (id: string) => id,
    _$sites: () => undefined,
    _$origin: (_declarationSlot: string, _originId: string, pair: unknown) => pair,
    _$track: TRACK,
  };
  const mod = (await import(dataModule(rewriteImportsForRender(code)))) as {
    default: (injected: typeof client) => void;
  };
  mod.default(client);
  const rendered = new Map<string, unknown>();
  for (const [id, body] of defined) {
    if (typeof body !== "function") continue;
    try {
      rendered.set(id, (body as (props: object) => unknown)({}));
    } catch {
      // Native-element bodies need a real DOM; component `_$createComponent` sites do not.
    }
  }
  return { defined, rendered };
}

/** Import the cold module as real ESM and invoke the wrap, recording `_$define`. */
async function defineSlotsFromEsm(code: string): Promise<Map<string, unknown>> {
  const defined = new Map<string, unknown>();
  const client = {
    _$at: (target: unknown) => target,
    _$define: (id: string, body: unknown) => {
      defined.set(id, body);
    },
    _$ref: (id: string) => id,
    _$sites: () => undefined,
    _$origin: (_declarationSlot: string, _originId: string, pair: unknown) => pair,
    _$track: TRACK,
  };
  const mod = (await import(dataModule(rewriteImportsToDataUrls(code, "esm-define.js")))) as {
    default: (injected: typeof client) => void;
  };
  mod.default(client);
  return defined;
}

function namedImportsFrom(code: string, fromUrl: string): string[] {
  const names: string[] = [];
  for (const stmt of parseModuleAst(code, "eco-imports.js").program.body) {
    if (stmt.type !== "ImportDeclaration") continue;
    if (stmt.source.value !== fromUrl) continue;
    for (const spec of stmt.specifiers) {
      if (spec.type !== "ImportSpecifier") continue;
      names.push(spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value);
    }
  }
  return names;
}

describe("emitRevision", () => {
  it("one cold module; tagged templates are byte-identical alone or beside others", async () => {
    const alone = await emitRevision(inputOf([{ def: DEF, source: ulSrc("TaskList"), nfIdOf }]));
    const beside = await emitRevision(
      inputOf([
        { def: DEF, source: ulSrc("TaskList"), nfIdOf },
        { def: OTHER, source: ulSrc("Other"), nfIdOf },
        { def: "app/a.tsx#A", source: ulSrc("A"), nfIdOf },
        { def: "app/b.tsx#B", source: ulSrc("B"), nfIdOf },
      ]),
    );
    const coldAlone = new TextDecoder().decode(alone.cold.bytes);
    const coldBeside = new TextDecoder().decode(beside.cold.bytes);
    expect(functionText(coldAlone, "TaskList")).toBe(functionText(coldBeside, "TaskList"));
    const tag = declarationTag(DEF);
    const otherTag = declarationTag(OTHER);
    expect(coldBeside).toContain(`_tmpl$$${tag}`);
    expect(coldBeside).toContain(`_tmpl$$${otherTag}`);
    expect(coldBeside).not.toMatch(/(?:^|[^$])_tmpl\$(?!\$)/m);
    expect(alone.cold.hash).not.toBe(beside.cold.hash);
  }, 60_000);

  it("the concatenation parses; one import per specifier; one _$delegateEvents", async () => {
    const click = `function TaskList() {
  return <button onClick={() => {}}>x</button>;
}
`;
    const input = `function Other() {
  return <input onInput={() => {}} />;
}
`;
    const out = await emitRevision(
      inputOf([
        { def: DEF, source: click, nfIdOf },
        { def: OTHER, source: input, nfIdOf },
      ]),
    );
    const code = new TextDecoder().decode(out.cold.bytes);
    parseModule(code);
    const sources = importSources(code);
    expect(new Set(sources).size).toBe(sources.length);
    for (const spec of sources) {
      expect(spec.startsWith("/"), spec).toBe(true);
    }
    expect(code.match(/_\$delegateEvents\(/g)).toHaveLength(1);
  }, 60_000);

  it("content is identity: hash === hashContentBytes(bytes), project URL for cold, release URL for the library, stable", async () => {
    const src = ulSrc("TaskList");
    const first = await emitRevision(inputOf([{ def: DEF, source: src, nfIdOf }]));
    const second = await emitRevision(inputOf([{ def: DEF, source: src, nfIdOf }]));
    expect(first.cold.hash).toBe(hashCanonicalId("b3:", first.cold.bytes));
    expect(first.library.hash).toBe(hashCanonicalId("b3:", first.library.bytes));
    expect(first.cold.url).toBe(clientModuleUrl(first.cold.hash));
    expect(first.library.url).toBe(releaseModuleUrl(first.library.hash));
    expect(first.cold.hash).toBe(second.cold.hash);
    expect([...first.cold.bytes]).toEqual([...second.cold.bytes]);
  }, 60_000);

  it("no bare specifier survives; catalog/solid is the ecosystem URL; unmapped is specifier error", async () => {
    const catalogSrc = `import { Button } from "@solidjs/router";
function TaskList() {
  return <Button>Save</Button>;
}
`;
    const out = await emitRevision(
      inputOf([{ def: DEF, source: catalogSrc, nfIdOf }], {
        foreignSpecifiers: ["@solidjs/router", "solid-js"],
      }),
    );
    expect(out.ecosystem).toBeDefined();
    const code = new TextDecoder().decode(out.cold.bytes);
    parseModule(code);
    for (const spec of importSources(code)) {
      expect(spec.startsWith("/m/"), spec).toBe(true);
      expect(spec).not.toBe("solid-js");
      expect(spec).not.toBe("@solidjs/web");
      expect(spec).not.toBe("@solidjs/router");
    }
    expect(code).toContain(out.ecosystem!.url);
    expect(code).toContain(out.library.url);

    const unmapped = `import { foo } from "not-a-real-package";
function TaskList() {
  return <div>{foo}</div>;
}
`;
    let caught: unknown;
    try {
      await emitRevision(inputOf([{ def: DEF, source: unmapped, nfIdOf }]));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClientCompileError);
    const err = caught as ClientCompileError;
    expect(err.phase).toBe("specifier");
    expect(err.code).toBe(CLIENT_COMPILE_CODE);
    expect(err.params.phase).toBe("specifier");
  }, 120_000);

  it("does not link a server-only imported binding into the executable client module", async () => {
    const { out } = await emitProject(
      [
        {
          path: "app/main.tsx",
          source: `import { seedProjects } from "./operations";
export default function App() { void seedProjects; return null; }
`,
        },
        {
          path: "app/operations.ts",
          source: `import { project } from "karst/db/schema";
export async function seedProjects() { "use server"; return project; }
`,
        },
      ],
      "server-only-import",
    );

    const evaluated = await importEmittedColdGraph(out);
    expect(typeof evaluated.default).toBe("function");
  }, 120_000);

  it("compiled client code reads import.meta.env from the public environment global", async () => {
    const { code, out } = await emitProject(
      [
        {
          path: "app/main.tsx",
          source: `function named(name: string) { return import.meta.env[name]; }
function zone() { const { PUBLIC_ZONE, PUBLIC_REGION: region } = import.meta.env; return import.meta.env["PUBLIC_CLOCK"] + PUBLIC_ZONE + region; }
export default function App() { return <a href={import.meta.env.PUBLIC_DOCS_URL} title={named("PUBLIC_TITLE") + zone()}>Docs</a>; }
`,
        },
      ],
      "public-env",
    );
    expect(code).not.toContain("import.meta");
    expect(code).toContain(`${PUBLIC_ENVIRONMENT_READ}.PUBLIC_DOCS_URL`);
    expect(code).toContain(`${PUBLIC_ENVIRONMENT_READ}[name]`);
    // The compile lists the literal-key reads it rewrote: member, string index and destructured
    // keys (an alias by its key). A computed key names nothing.
    expect(clientEnvironmentNamesV1(out.linkOwners)).toEqual([
      "PUBLIC_CLOCK",
      "PUBLIC_DOCS_URL",
      "PUBLIC_REGION",
      "PUBLIC_ZONE",
    ]);
    // oxlint-disable-next-line eslint/no-eval -- evaluates the emitted read expression in the global scope
    const read = (member: string): unknown => (0, eval)(`${PUBLIC_ENVIRONMENT_READ}${member}`);
    const slot = globalThis as unknown as Record<symbol, unknown>;
    // Without the global every read is undefined, never a throw.
    expect(read(".PUBLIC_DOCS_URL")).toBeUndefined();
    // The public view never holds SECRET, so a computed read of it is undefined.
    slot[PUBLIC_ENVIRONMENT_GLOBAL] = publicEnvironmentOf({
      PUBLIC_DOCS_URL: "https://docs.example",
      SECRET: "s",
    });
    try {
      expect(read(".PUBLIC_DOCS_URL")).toBe("https://docs.example");
      expect(read('["SECRET"]')).toBeUndefined();
    } finally {
      delete slot[PUBLIC_ENVIRONMENT_GLOBAL];
    }
  }, 120_000);

  it("the two bundles share Solid and the browser server-function registry", async () => {
    const catalogSrc = `import { Button } from "@solidjs/router";
function TaskList() {
  return <Button>Save</Button>;
}
`;
    const out = await emitRevision(
      inputOf([{ def: DEF, source: catalogSrc, nfIdOf }], {
        foreignSpecifiers: ["@solidjs/router", "solid-js"],
      }),
    );
    expect(out.ecosystem).toBeDefined();
    const eco = new TextDecoder().decode(out.ecosystem!.bytes);
    const lib = new TextDecoder().decode(out.library.bytes);
    expect(lib).toContain("bootClientRevision");
    expect(eco).not.toContain("VENDORED (@karst/solid-kernel)");
    expect(eco).not.toContain("globalThis.Solid$$");
    expect(eco).toContain(out.library.url);
    expect(eco).not.toMatch(/from\s+["']solid-js["']/);
    expect(eco).not.toMatch(/from\s+["']@solidjs\/web["']/);
    expect(eco).not.toContain("@solidjs/web/server-functions");
    const ecoImports = namedImportsFrom(eco, out.library.url);
    expect(ecoImports.length, "ecosystem must import the library by URL").toBeGreaterThan(0);
    expect(ecoImports).toEqual(
      expect.arrayContaining([
        "createServerReference",
        "decodeResponsePayload",
        "subscribeFlightData",
      ]),
    );
    const libExports = exportedNames(lib);
    expect([...libExports]).toEqual(
      expect.arrayContaining(["getFlightDataConsumer", "subscribeFlightData"]),
    );
    const missing = ecoImports.filter((n) => !libExports.has(n));
    expect(missing, `ecosystem imports missing from library: ${missing.join(", ")}`).toEqual([]);
  }, 120_000);

  it("the complete module map survives the tag pass and a dropped project import", async () => {
    const src = `import { TaskCard } from "./card";
import { Show } from "solid-js";
function TaskList(props) {
  return (
    <Show when={true}>
      <ul></ul>
    </Show>
  );
}
`;
    const out = await emitRevision(
      belowAdmissionSiteInputOf(
        [{ def: DEF, source: src, nfIdOf }],
        [
          {
            def: DEF,
            marker: "<Show",
            siteId: "s1",
            contentId: `b3:${"1".repeat(64)}`,
            head: { kind: "control-flow", binding: "Show" },
          },
          {
            def: DEF,
            marker: "<ul",
            siteId: "s2",
            contentId: `b3:${"2".repeat(64)}`,
            head: { kind: "intrinsic", tag: "ul" },
          },
        ],
        { authoredSourceMaps: true, sourceOrigins: belowAdmissionIdentityOrigins(DEF, src) },
      ),
    );
    const code = new TextDecoder().decode(out.cold.bytes);
    expect(code).not.toContain("./card");
    const tag = declarationTag(DEF);
    const tagged = `_tmpl$$${tag}`;
    const lineIdx = code.split("\n").findIndex((l) => l.includes(tagged));
    expect(lineIdx, code).toBeGreaterThan(-1);
    const lines = code.split("\n");
    const map = out.cold.map;
    expect(map).toBeDefined();
    const useIdx = lines.findIndex((l, i) => i !== lineIdx && l.includes(tagged));
    expect(useIdx, "JSX backend use-site must exist").toBeGreaterThan(-1);
    const useOrig = originalPositionFor(map!, useIdx + 1, lines[useIdx]!.indexOf(tagged));
    expect(
      useOrig,
      "use-site must map through the composed map, not only hoist seeding",
    ).toBeDefined();
    expect(useOrig!.line, JSON.stringify(useOrig)).toBeGreaterThan(1);

    const table = out.sites.get(DEF);
    expect(table).toBeDefined();
    const showSite = Object.values(table!)[0];
    expect(showSite, "Show site must be minted").toBeDefined();
    expect(useOrig!.line).toBeGreaterThanOrEqual(showSite!.span[0]);
    expect(useOrig!.line).toBeLessThanOrEqual(showSite!.span[2]);

    const store = installClientExecution();
    setSiteModuleUrl(out.cold.url);
    store._$sites(DEF, table!);
    // SiteRecord.span is 1-based columns; VLQ originalColumn is 0-based.
    const joined = resolveSite(out.cold.url, useOrig!.line, useOrig!.column + 1);
    expect(joined?.record.id).toBe(showSite!.id);
    expect(joined?.slot).toBe(DEF);
    store.dispose();
  }, 60_000);

  it("span remap keeps a duplicate line on its own placement, not the first text match", () => {
    // An extra `alpha();` *before* the placement is what distinguishes span
    // remap from the production line-text remapper at 1c488deeb: that walker
    // assigns isolated lines to the first unused final line of equal text, so
    // two identical `alpha();` lines after a non-matching import prefix still
    // line up 1-1. The plant steals the first text match.
    const isolated = "first();\nalpha();\nalpha();\n";
    const plant = "alpha();\n";
    const final = plant + isolated;
    const isolatedMap = { mappings: ";;AASI" };
    const remapped = remapMapToFinal(isolatedMap, isolated, final, [
      {
        chunkIndex: 0,
        isolatedStart: 0,
        isolatedEnd: isolated.length,
        finalStart: plant.length,
        finalEnd: plant.length + isolated.length,
      },
    ]);
    const bytes = new TextEncoder().encode(JSON.stringify(remapped));
    const isolatedBytes = new TextEncoder().encode(JSON.stringify(isolatedMap));
    expect(originalPositionFor(isolatedBytes, 3, 0)).toEqual({ line: 10, column: 4 });
    const finalLines = final.split("\n");
    expect(finalLines[0]).toBe("alpha();");
    expect(finalLines[2]).toBe("alpha();");
    expect(finalLines[3]).toBe("alpha();");
    expect(
      originalPositionFor(bytes, 4, 0),
      "second isolated alpha follows its span (final line 4)",
    ).toEqual({ line: 10, column: 4 });
    expect(
      originalPositionFor(bytes, 3, 0),
      "used-set line-text remap binds the first isolated alpha",
    ).toBeUndefined();
    expect(
      originalPositionFor(bytes, 1, 0),
      "indexOf line-text remap binds the plant",
    ).toBeUndefined();
  });

  it("two files aliasing different exports to one local each keep their own export", async () => {
    const { code } = await emitProject([
      {
        path: "app/a.tsx",
        source: `import { Button as X } from "@solidjs/router";
export function A(props: {}) {
  return <X>A</X>;
}
`,
      },
      {
        path: "app/main.tsx",
        source: `import { Popover as X } from "@solidjs/router";
export function App(props: {}) {
  return <X />;
}
`,
      },
    ]);
    parseModule(code);
    // One export keeps the authored local and the other takes a second spelling.
    const locals = new Map(
      [...code.matchAll(/\b(Button|Popover) as ([\w$]+)/gu)].map((match) => [match[1], match[2]]),
    );
    expect([...locals.keys()].sort()).toEqual(["Button", "Popover"]);
    expect(new Set(locals.values()).size).toBe(2);
    expect([...locals.values()]).toContain("X");
    const { rendered } = await renderDefinedFromEsm(code);
    expect(rendered.get("app/a.tsx#A"), code).toEqual({
      c: "CATALOG_BUTTON",
      p: { children: "A" },
    });
    const app = rendered.get("app/main.tsx#App") as { c: unknown };
    expect(typeof app.c, code).toBe("function");
  }, 120_000);

  it("mergeImports keeps Button as B beside Button as two specifiers of one export", async () => {
    const client = `export default (client) => {
  const { _$at, _$define, _$ref, _$sites } = client;
};
`;
    const { code } = await mergeImports([
      `import { Button as B } from "/eco.js";\n${client}`,
      `import { Button } from "/eco.js";\n${client}`,
    ]);
    expect(code).toMatch(/import \{ Button, Button as B \} from "\/eco\.js"/);
  });

  it("mergeImports gives one local bound to two exports a second spelling in the later chunk", async () => {
    const chunk = (
      specifier: string,
      slot: string,
    ) => `import { Switch } from ${JSON.stringify(specifier)};
export default (client) => {
  const { _$at, _$define, _$ref, _$sites } = client;
  _$define(${JSON.stringify(slot)}, () => Switch);
};
`;
    const { code } = await mergeImports([
      chunk("/lib.js", "app/pick.tsx#Pick"),
      chunk("/eco.js", "app/main.tsx#App"),
      chunk("/eco.js", "app/main.tsx#Other"),
    ]);
    // The first chunk keeps the authored local; both later chunks share one new binding.
    expect(importSources(code)).toEqual(["/eco.js", "/lib.js"]);
    expect(code).toContain('import { Switch as _$Switch } from "/eco.js";');
    expect(code).toContain('import { Switch } from "/lib.js";');
    expect(code).toContain('_$define("app/pick.tsx#Pick", () => Switch);');
    expect(code).toContain('_$define("app/main.tsx#App", () => _$Switch);');
    expect(code).toContain('_$define("app/main.tsx#Other", () => _$Switch);');
  });

  it("an aliased catalog import stays bound through emit", async () => {
    const project = await projectOf([
      {
        path: "app/main.tsx",
        source: `import { Button as B } from "@solidjs/router";
export function App(props: {}) {
  return <B>Save</B>;
}
`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    expect(input).toBeDefined();
    expect(input!.declarations[0]!.source).toContain("Button as B");
    const out = await emitRevision(input!);
    const code = new TextDecoder().decode(out.cold.bytes);
    expect(code).toMatch(/Button as B/);
    expect(code).toMatch(/_\$at\(B,/);
    expect(code).not.toMatch(/_\$at\(Button,/);
  }, 120_000);

  it("ClientCompileError carries the underlying failure as cause", async () => {
    let caught: unknown;
    try {
      await emitRevision(
        inputWithoutCanonicalRoster([
          { def: DEF, source: "function TaskList() { return <; }", nfIdOf },
        ]),
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClientCompileError);
    const err = caught as ClientCompileError;
    expect(err.cause).toBeDefined();
    expect(err.cause).toBeInstanceOf(Error);
    expect(String((err.cause as Error).message).length).toBeGreaterThan(0);
  }, 60_000);

  it("a TaskList-shaped source closes", async () => {
    const src = `import { createSignal, createMemo, Show, For } from "solid-js";
import { Button } from "@solidjs/router";
function TaskList(props) {
  const [draft, setDraft] = createSignal("");
  const [items, setItems] = createSignal([]);
  const hasItems = createMemo(() => items().length > 0);
  return (
    <section>
      <Show when={hasItems()} fallback={<p>No tasks</p>}>
        {() => {
          const [shown, setShown] = createSignal(true);
          return (
            <ul>
              <For each={items()}>
                {(item) => {
                  const [done, setDone] = createSignal(false);
                  return <li>{item.title}{done() ? "x" : ""}{shown() ? "y" : ""}<Button>ok</Button></li>;
                }}
              </For>
            </ul>
          );
        }}
      </Show>
    </section>
  );
}
`;
    const out = await emitRevision(
      belowAdmissionSiteInputOf(
        [{ def: DEF, source: src, nfIdOf }],
        [
          {
            def: DEF,
            marker: "<section",
            siteId: "s1",
            contentId: `b3:${"1".repeat(64)}`,
            head: { kind: "intrinsic", tag: "section" },
          },
          {
            def: DEF,
            marker: "<Show",
            siteId: "s2",
            contentId: `b3:${"2".repeat(64)}`,
            head: { kind: "control-flow", binding: "Show" },
          },
          {
            def: DEF,
            marker: "<p",
            siteId: "s3",
            contentId: `b3:${"3".repeat(64)}`,
            head: { kind: "intrinsic", tag: "p" },
          },
          {
            def: DEF,
            marker: "<ul",
            siteId: "s4",
            contentId: `b3:${"4".repeat(64)}`,
            head: { kind: "intrinsic", tag: "ul" },
          },
          {
            def: DEF,
            marker: "<For",
            siteId: "s5",
            contentId: `b3:${"5".repeat(64)}`,
            head: { kind: "control-flow", binding: "For" },
          },
          {
            def: DEF,
            marker: "<li",
            siteId: "s6",
            contentId: `b3:${"6".repeat(64)}`,
            head: { kind: "intrinsic", tag: "li" },
          },
          {
            def: DEF,
            marker: "<Button",
            siteId: "s7",
            contentId: `b3:${"7".repeat(64)}`,
            head: {
              kind: "component",
              binding: { scope: "module", modulePath: "app/main.tsx", localName: "Button" },
            },
          },
        ],
        {
          foreignSpecifiers: ["@solidjs/router", "solid-js"],
        },
      ),
    );
    const code = new TextDecoder().decode(out.cold.bytes);
    parseModule(code);
    expect(code).toMatch(/function TaskList/);
    expect(code).toMatch(/createSignal\(""\)/);
    expect(code).toMatch(/createSignal\(\[\]\)/);
    expect(code).toMatch(/createMemo\(/);
  }, 120_000);

  it("the injected client bindings are the closed runtime set", () => {
    expect(CLIENT_INJECTED_BINDINGS).toEqual([
      "client",
      "_$at",
      "_$define",
      "_$ref",
      "_$route",
      "_$notFound",
      "_$sites",
      "_$import",
      "_$namespace",
      "_$origin",
      "_$managedQueryFactories",
      "_$attach",
      "_$track",
    ]);
  });

  it("the revision carries the compiler's signal facts", async () => {
    const source = `import { createSignal, Show } from "solid-js";
export function App(props: {}) {
  const [draft, setDraft] = createSignal("");
  return <Show when={draft()}><p>ok</p></Show>;
}
`;
    const { input, out, code } = await emitProject([{ path: "app/main.tsx", source }]);
    expect(code).toContain('_$origin("app/main.tsx#App", "o0", createSignal(""))');
    const [origin, ...moreOrigins] = out.signalFacts.origins;
    expect(moreOrigins).toEqual([]);
    expect(origin!.originId).toBe("o0");
    expect(origin!.declarationSlot).toBe("app/main.tsx#App");
    expect(origin!.transferable).toBe(true);
    expect(origin!.declaration.contentId).toBe(
      input.authoredSiteRoster!.rows.find(
        (row) => JSON.stringify(row.ref) === JSON.stringify(origin!.declaration.ref),
      )?.contentId,
    );
    expect(origin!.declaration.ref.container.kind).toBe("declaration");
    expect(
      out.signalFacts.links.map((link) => [link.declarationSlot, link.kind, link.placement.kind]),
    ).toEqual([["app/main.tsx#App", "show", "body"]]);
    expect(out.signalFacts.untagged).toEqual([]);
  }, 120_000);

  it("each emitted call names the declaration that AUTHORED it, not the one that runs it", async () => {
    // Both declarations start their own ordinal at `o0`, and `Panel`'s body is what actually
    // runs `App`'s creation (it is inside the children expression `Panel` reads). The token
    // alone therefore does not identify an origin; the slot the compiler binds beside it does,
    // and it is the slot of the chunk being compiled.
    const source = `import { createSignal } from "solid-js";
export function Panel(props: { children?: Children }) {
  const [own, setOwn] = createSignal("panel");
  return <section>{props.children}{own()}{String(typeof setOwn)}</section>;
}
export function App(props: {}) {
  const [note, setNote] = createSignal("app");
  return <Panel>{note() + String(typeof setNote)}</Panel>;
}
`;
    const { out, code } = await emitProject([{ path: "app/main.tsx", source }]);
    expect(code).toContain('_$origin("app/main.tsx#App", "o0", createSignal("app"))');
    expect(code).toContain('_$origin("app/main.tsx#Panel", "o0", createSignal("panel"))');
    // The plan rows the runtime decides against carry exactly those pairs.
    expect(out.signalFacts.origins.map((row) => [row.declarationSlot, row.originId])).toEqual([
      ["app/main.tsx#App", "o0"],
      ["app/main.tsx#Panel", "o0"],
    ]);
  }, 120_000);

  it("rewrites dynamic import to the authenticated request carrier and emits the project namespace", async () => {
    const project = await projectOf([
      {
        path: "app/lazy.tsx",
        source: `export function LazyPage(props: {}) { return <div>lazy</div>; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  const load = () => import("./lazy");
  return <button onClick={load}>load</button>;
}\n`,
      },
    ]);
    const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" });
    const out = await emitRevision(input);
    const code = new TextDecoder().decode(out.cold.bytes);
    expect(code).not.toMatch(/(?:^|[^\w$])import\s*\(/);
    expect(code).toContain("_$import({");
    expect(code).toContain(JSON.stringify(out.authoredImportTables[0]!.tableId));
    expect(code).toContain("_$namespace(");
    expect(out.authoredImportTables[0]).toMatchObject({ importer: "app/main.tsx" });
    expect(out.projectNamespaces[0]!.exports[0]!.authored).toBe("LazyPage");
  });

  it("a module-scope Object.keys const closes", async () => {
    const out = await emitRevision(
      inputOf([
        {
          def: "app/main.tsx#KEYS",
          source: `const KEYS = Object.keys({ a: 1 });\n`,
          nfIdOf,
          placement: "scope",
        },
        { def: DEF, source: `function TaskList() { return <div>{KEYS[0]}</div>; }\n`, nfIdOf },
      ]),
    );
    const code = new TextDecoder().decode(out.cold.bytes);
    parseModule(code);
    expect(code).toMatch(/(?:const|let|var) KEYS\b/);
    expect(code).toContain("Object.keys");
  }, 60_000);

  it("emits a module helper that calls JSON.stringify of a live read", async () => {
    const src = `import { createMemo } from "solid-js";
function renderRows(value: unknown) {
  return JSON.stringify(value);
}
export function TaskList() {
  const rows = createMemo(() => [{ title: "a" }]);
  return <main>{renderRows(rows())}</main>;
}
`;
    const out = await emitRevision(
      inputOf([{ def: DEF, source: src, nfIdOf }], {
        foreignSpecifiers: ["solid-js"],
      }),
    );
    const code = new TextDecoder().decode(out.cold.bytes);
    parseModule(code);
    expect(code).toContain("JSON.stringify");
    expect(code).toContain("renderRows");
    expect(code).toMatch(/rows\s*\(/);
    expect(code).not.toContain('JSON.stringify([{ title: "a" }])');
  }, 60_000);

  it("ecosystemTouched lists exactly the non-project specifiers, sorted, no verdict", async () => {
    const out = await emitRevision(
      inputOf([{ def: DEF, source: ulSrc("TaskList"), nfIdOf }], {
        foreignSpecifiers: ["solid-js", "@solidjs/web"],
      }),
    );
    expect(out.ecosystemTouched).toEqual(["@solidjs/web", "solid-js"]);
    expect(out.ecosystem).toBeUndefined();
  }, 60_000);

  it("11R: an aliased cross-file project import stays bound and evaluates", async () => {
    const { code } = await emitProject([
      { path: "app/data.tsx", source: `export const LABELS = { save: "Save" };\n` },
      {
        path: "app/main.tsx",
        source: `import { LABELS as L } from "./data";
export function App(props: {}) {
  return <div>{L.save}</div>;
}
`,
      },
    ]);
    parseModule(code);
    expect(code).not.toContain("./data");
    expect(code).toMatch(/LABELS\$[0-9a-f]{32}\.save|L\.save/);
    evaluateCold(code);
  }, 60_000);

  it("11R: a module-scope browser global constructor compiles and evaluates", async () => {
    const { code } = await emitProject([
      {
        path: "app/main.tsx",
        source: `const io = new IntersectionObserver(() => {});
export function App(props: {}) { return <div>ok</div>; }
`,
      },
    ]);
    parseModule(code);
    expect(code).toContain("IntersectionObserver");
    evaluateCold(code);
  }, 60_000);

  it("11R: two files with the same unexported const evaluate without colliding", async () => {
    const { code } = await emitProject([
      {
        path: "app/a.tsx",
        source: `const ITEMS = ["a"];
export function A(props: {}) { return <div>{ITEMS[0]}</div>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `const ITEMS = ["b"];
export function App(props: {}) { return <div>{ITEMS[0]}</div>; }
`,
      },
    ]);
    parseModule(code);
    const tagged = code.match(/ITEMS\$[0-9a-f]{32}/g) ?? [];
    expect(new Set(tagged).size, code).toBeGreaterThanOrEqual(2);
    expect(code).not.toMatch(/(?:const|let|var) ITEMS(?:\s|=)/);
    evaluateCold(code);
  }, 60_000);

  it("11R: Button as B beside Button merges and evaluates", async () => {
    const { code } = await emitProject([
      {
        path: "app/a.tsx",
        source: `import { Button as B } from "@solidjs/router";
export function A(props: {}) {
  return <B>A</B>;
}
`,
      },
      {
        path: "app/main.tsx",
        source: `import { Button } from "@solidjs/router";
export function App(props: {}) {
  return <Button>Save</Button>;
}
`,
      },
    ]);
    parseModule(code);
    expect(code).toMatch(/Button as B/);
    expect(code).toMatch(/\bButton\b/);
    expect(code).toMatch(/_\$at\(B,/);
    expect(code).toMatch(/_\$at\(Button,/);
    evaluateCold(code);
  }, 120_000);

  it("T4C: scope and entry chunks preserve generic async, generator, switch, and optional forms", async () => {
    const out = await emitRevision(
      inputOf([
        {
          def: "app/main.tsx#load",
          placement: "scope",
          source: `export async function load() {
  return 1;
}
`,
          nfIdOf: () => undefined,
        },
        {
          def: "app/main.tsx#stream",
          placement: "scope",
          source: `export async function* stream(values) {
  for await (const value of values) yield value;
}
`,
          nfIdOf: () => undefined,
        },
        {
          def: DEF,
          source: `export function TaskList() {
  const plain = function () { return 1; };
  const generator = function* () { yield 1; };
  const asyncFn = async function () { return 1; };
  const asyncGenerator = async function* () { yield 1; };
  const asyncArrow = async () => 1;
  const obj = { a: 1 };
  const key = "a";
  const maybe = undefined;
  let label = "other";
  switch (1) {
    case 1:
      label = "one";
      break;
    default:
      label = "default";
  }
  return <div>{label}{obj?.a}{obj?.[key]}{maybe?.()}</div>;
}
`,
          nfIdOf: () => undefined,
        },
      ]),
    );
    const code = new TextDecoder().decode(out.cold.bytes);
    parseModule(code);
    expect(code).toContain("export async function load()");
    expect(code).toContain("export async function* stream(values)");
    expect(code).toContain("for await (const value of values)");
    expect(code).toContain("const plain = function ()");
    expect(code).toContain("const generator = function* ()");
    expect(code).toContain("const asyncFn = async function ()");
    expect(code).toContain("const asyncGenerator = async function* ()");
    expect(code).toContain("const asyncArrow = async () => 1");
    expect(code).toContain("switch (1)");
    expect(code).toContain("case 1:");
    expect(code).toContain("default:");
    expect(code).toContain("obj?.a");
    expect(code).toContain("obj?.[key]");
    expect(code).toContain("maybe?.()");
  }, 120_000);

  it("T4C: file remaps preserve a named function expression's private self-binding", () => {
    const remapped = applyNameRemap(
      `const value = 1;
const fn = function value() { return value; };
`,
      new Map([["value", "value$allocated"]]),
      DEF,
    );
    expect(remapped).toContain("const value$allocated = 1;");
    expect(remapped).toContain("function value() { return value; }");
    expect(remapped).not.toContain("function value$allocated");
  });

  it("T4C: file remaps include authored bindings moved into the default wrapper", () => {
    const remapped = applyNameRemap(
      `export default (client) => {
  const Button = client.Component;
  return <Button />;
};
`,
      new Map([["Button", "Button$allocated"]]),
      DEF,
    );
    expect(remapped).toContain("const Button$allocated = client.Component;");
    expect(remapped).toContain("<Button$allocated />");
    expect(remapped).not.toContain("const Button =");
  });

  it("T4C: file remaps leave nested JSX shadow bindings untouched", () => {
    const remapped = applyNameRemap(
      `export default (client) => {
  const Button = client.Component;
  function render(Button) {
    return <Button />;
  }
  return <Button />;
};
`,
      new Map([["Button", "Button$allocated"]]),
      DEF,
    );
    expect(remapped).toContain("const Button$allocated = client.Component;");
    expect(remapped).toContain("function render(Button) {");
    expect(remapped).toContain("return <Button />;");
    expect(remapped).toContain("return <Button$allocated />;");
  });

  it("T4C: file remaps leave external library JSX imports untouched", () => {
    const source = `import { Button } from "some-library";
export default (client) => {
  return <Button />;
};
`;
    expect(applyNameRemap(source, new Map([["Button", "Button$allocated"]]), DEF)).toBe(source);
  });

  it("11R2 FN1: same-file function called at module scope evaluates as ESM", async () => {
    const { code } = await emitProject([
      {
        path: "app/main.tsx",
        source: `function greet() { return "hi"; }
const msg = greet();
if (msg !== "hi") throw new Error("greet did not bind");
export function App(props: {}) { return <div>{msg}</div>; }
`,
      },
    ]);
    parseModule(code);
    const wrap = code.indexOf("export default");
    expect(code.search(/function greet\$/), code).toBeGreaterThan(-1);
    expect(code.search(/function greet\$/)).toBeLessThan(wrap);
    const ev = await evaluateAsEsm(code);
    expect(ev.ok, "error" in ev ? ev.error : code).toBe(true);
  }, 60_000);

  it("11R2 FN2: aliased project import of a function used at module scope evaluates as ESM", async () => {
    const { code } = await emitProject([
      { path: "app/util.tsx", source: `export function greet() { return "hi"; }\n` },
      {
        path: "app/main.tsx",
        source: `import { greet as fmt } from "./util";
const msg = fmt();
if (msg !== "hi") throw new Error("fmt did not bind");
export function App(props: {}) { return <div>{msg}</div>; }
`,
      },
    ]);
    parseModule(code);
    const ev = await evaluateAsEsm(code);
    expect(ev.ok, "error" in ev ? ev.error : code).toBe(true);
  }, 60_000);

  it("11R2 FN3: module-scope if / for-of / try calling a function evaluate as ESM", async () => {
    for (const row of [
      {
        kind: "if",
        source: `function setup() { return 1; }
if (true) { if (setup() !== 1) throw new Error("if"); }
export function App(props: {}) { return <div>ok</div>; }
`,
      },
      {
        kind: "for-of",
        source: `function id(n: number) { return n; }
for (const x of [1].map(id)) { if (x !== 1) throw new Error("for-of"); }
export function App(props: {}) { return <div>ok</div>; }
`,
      },
      {
        kind: "try-finally",
        source: `function boom() { return 2; }
try { if (boom() !== 2) throw new Error("try"); } finally {}
export function App(props: {}) { return <div>ok</div>; }
`,
      },
      {
        kind: "try-catch",
        source: `function boom() { return 3; }
try { if (boom() !== 3) throw new Error("try-catch"); } catch (e) { throw e; }
export function App(props: {}) { return <div>ok</div>; }
`,
      },
    ] as const) {
      const { code } = await emitProject([{ path: "app/main.tsx", source: row.source }]);
      parseModule(code);
      const ev = await evaluateAsEsm(code);
      expect(ev.ok, `${row.kind}: ${"error" in ev ? ev.error : code}`).toBe(true);
    }
  }, 60_000);

  it("11R2 FN5: two unexported helpers evaluate as distinct ESM bindings", async () => {
    const { code } = await emitProject([
      {
        path: "app/a.tsx",
        source: `function helper() { return "a"; }
export function A(props: {}) { return <div>{helper()}</div>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `function helper() { return "b"; }
export function App(props: {}) { return <div>{helper()}</div>; }
`,
      },
    ]);
    parseModule(code);
    const tagged = code.match(/function helper\$[0-9a-f]{8}/g) ?? [];
    expect(new Set(tagged).size, code).toBe(2);
    expect(code).not.toMatch(/function helper\s*\(/);
    const ev = await evaluateAsEsm(code);
    expect(ev.ok, "error" in ev ? ev.error : code).toBe(true);
  }, 60_000);

  it("11R2 FN6: cross-file destructure and string-index keep authored keys and evaluate", async () => {
    const { code } = await emitProject([
      { path: "app/data.tsx", source: `export const ROW = { title: "ok" };\n` },
      {
        path: "app/main.tsx",
        source: `import { ROW } from "./data";
const ITEMS = ["alpha"];
const boxed = { ITEMS: ITEMS };
const { title } = ROW;
const first = boxed["ITEMS"][0];
if (title !== "ok") throw new Error("destructure bound " + String(title));
if (first !== "alpha") throw new Error("string index bound " + String(first));
export function App(props: {}) { return <div>{title}{first}</div>; }
`,
      },
    ]);
    parseModule(code);
    expect(code).toMatch(/\{\s*title:\s*title\$[0-9a-f]{32}\s*\}/);
    expect(code).toMatch(/ITEMS:\s*ITEMS\$[0-9a-f]{32}/);
    expect(code).toContain('["ITEMS"]');
    const ev = await evaluateAsEsm(code);
    expect(ev.ok, "error" in ev ? ev.error : code).toBe(true);
  }, 60_000);

  it("11R2 FP1: module-scope while and ExprStmt compile and evaluate as ESM", async () => {
    for (const row of [
      {
        kind: "While",
        source: `while (false) {}
export function App(props: {}) { return <div>ok</div>; }
`,
      },
      {
        kind: "ExprStmt",
        source: `1 + 1;
export function App(props: {}) { return <div>ok</div>; }
`,
      },
    ] as const) {
      const { code } = await emitProject([{ path: "app/main.tsx", source: row.source }]);
      parseModule(code);
      const ev = await evaluateAsEsm(code);
      expect(ev.ok, `${row.kind}: ${"error" in ev ? ev.error : code}`).toBe(true);
    }
  }, 60_000);

  it("11R2 FP2: two files const [a, b] evaluate without colliding", async () => {
    const { code } = await emitProject([
      {
        path: "app/a.tsx",
        source: `const [a, b] = [1, 2];
export function A(props: {}) { return <div>{a}{b}</div>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `const [a, b] = [3, 4];
export function App(props: {}) { return <div>{a}{b}</div>; }
`,
      },
    ]);
    parseModule(code);
    expect(code.match(/a\$[0-9a-f]{8}/g)?.length, code).toBeGreaterThanOrEqual(2);
    expect(code.match(/b\$[0-9a-f]{8}/g)?.length, code).toBeGreaterThanOrEqual(2);
    const ev = await evaluateAsEsm(code);
    expect(ev.ok, "error" in ev ? ev.error : code).toBe(true);
  }, 60_000);

  it("11R3: unused same-name Cards in two files each bind their own _$define body", async () => {
    const { code } = await emitProject([
      {
        path: "app/a.tsx",
        source: `function Card(props: {}) { return <div>a</div>; }
export function A(props: {}) { return <div>ok</div>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `function Card(props: {}) { return <div>b</div>; }
export function App(props: {}) { return <div>ok</div>; }
`,
      },
    ]);
    parseModule(code);
    expect(code).not.toMatch(/function Card\s*\(/);
    const tagged = code.match(/function Card\$[0-9a-f]{32}/g) ?? [];
    expect(new Set(tagged).size, code).toBe(2);
    expect(code).toMatch(/_\$define\("app\/a\.tsx#Card", _track\$\w+\.d\(Card\$[0-9a-f]{32}\)\)/);
    expect(code).toMatch(
      /_\$define\("app\/main\.tsx#Card", _track\$\w+\.d\(Card\$[0-9a-f]{32}\)\)/,
    );
    const defined = await defineSlotsFromEsm(code);
    const a = defined.get("app/a.tsx#Card");
    const b = defined.get("app/main.tsx#Card");
    expect(typeof a, code).toBe("function");
    expect(typeof b, code).toBe("function");
    expect(a, "both slots received the last Card body").not.toBe(b);
    expect(String(a)).not.toBe(String(b));
  }, 60_000);

  it("11R3: used same-name Cards in two files each bind their own _$define body", async () => {
    const { code } = await emitProject([
      {
        path: "app/a.tsx",
        source: `function Card(props: {}) { return <div>a</div>; }
export function A(props: {}) { return <Card />; }
`,
      },
      {
        path: "app/main.tsx",
        source: `function Card(props: {}) { return <div>b</div>; }
export function App(props: {}) { return <Card />; }
`,
      },
    ]);
    parseModule(code);
    expect(code).toContain('_$ref("app/a.tsx#Card")');
    expect(code).toContain('_$ref("app/main.tsx#Card")');
    expect(code).not.toMatch(/function Card\s*\(/);
    const defined = await defineSlotsFromEsm(code);
    const a = defined.get("app/a.tsx#Card");
    const b = defined.get("app/main.tsx#Card");
    expect(typeof a, code).toBe("function");
    expect(typeof b, code).toBe("function");
    expect(a, "both slots received the last Card body").not.toBe(b);
    expect(String(a)).not.toBe(String(b));
  }, 60_000);

  it("11R4: module-scope JSX of an imported wrap-moved component reads the component's slot", async () => {
    const { code, input } = await emitProject([
      {
        path: "app/card.tsx",
        source: `export function Card(props: {}) { return <div>card</div>; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { Card } from "./card";
const unused = <Card />;
export function App(props: {}) { return <div>ok</div>; }
`,
      },
    ]);
    parseModule(code);
    const { rendered } = await renderDefinedFromEsm(code);
    const unused = input.fileRemaps!.get("app/main.tsx")!.get("unused")!;
    // A module-scope site mints no `_$at` token: the element reads the slot directly.
    expect(rendered.get("app/main.tsx#<module-scope>"), code).toEqual({
      [unused]: { c: "app/card.tsx#Card", p: {} },
    });
  }, 60_000);

  it.each([
    ["its own name", `import { Card } from "./card";\nconst held = Card;\n`],
    ["an alias", `import { Card as C } from "./card";\nconst held = C;\n`],
  ])(
    "11R4: a module-scope value of an imported wrap-moved component, under %s, reads the component's slot",
    async (_name, head) => {
      const { code, input } = await emitProject([
        {
          path: "app/card.tsx",
          source: `export function Card(props: {}) { return <div>card</div>; }\n`,
        },
        {
          path: "app/main.tsx",
          source: `${head}export function App(props: {}) { return <div>ok</div>; }\n`,
        },
      ]);
      parseModule(code);
      // The harness `_$ref` returns the slot id, so the scope record shows which slot the value reads.
      const { rendered } = await renderDefinedFromEsm(code);
      const held = input.fileRemaps!.get("app/main.tsx")!.get("held")!;
      expect(rendered.get("app/main.tsx#<module-scope>"), code).toEqual({
        [held]: "app/card.tsx#Card",
      });
    },
    60_000,
  );

  it("11R4: a module-scope direct call of a wrap-moved component binds the slot's call port", async () => {
    const { code } = await emitProject([
      {
        path: "app/card.tsx",
        source: `export function Card(props: {}) { return <div>card</div>; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { Card } from "./card";
const made = Card({});
export function App(props: {}) { return <div>ok</div>; }
`,
      },
    ]);
    parseModule(code);
    // Not the cold module's function: a delta of the scope could not name it.
    expect(code).toMatch(
      /const (Card\$call\$[0-9a-f]+) = _\$ref\("app\/card\.tsx#Card", "call"\);\s+const made\$[0-9a-f]+ = \1\(\{\}\);/u,
    );
  }, 60_000);

  it("11R4: a constructed wrap-moved component at module scope is still a coded drop refusal", async () => {
    await expect(
      emitProject([
        {
          path: "app/card.tsx",
          source: `export function Card(props: {}) { return <div>card</div>; }\n`,
        },
        {
          path: "app/main.tsx",
          source: `import { Card } from "./card";
const made = new (Card as never)();
export function App(props: {}) { return <div>ok</div>; }
`,
        },
      ]),
    ).rejects.toMatchObject({
      code: CLIENT_COMPILE_CODE,
      phase: "closure",
      message: expect.stringMatching(/dropped name "Card"/),
    });
  }, 60_000);

  it("11R4: used imported wrap-moved component still binds its _$define body", async () => {
    const { code } = await emitProject([
      {
        path: "app/card.tsx",
        source: `export function Card(props: {}) { return <div>card</div>; }\n`,
      },
      {
        path: "app/main.tsx",
        source: `import { Card } from "./card";
export function App(props: {}) { return <Card />; }
`,
      },
    ]);
    parseModule(code);
    expect(code).toContain('_$ref("app/card.tsx#Card")');
    expect(code).toMatch(
      /_\$define\("app\/card\.tsx#Card", _track\$\w+\.d\(Card\$[0-9a-f]{32}\)\)/,
    );
    const ev = await evaluateAsEsm(code);
    expect(ev.ok, "error" in ev ? ev.error : code).toBe(true);
    const defined = await defineSlotsFromEsm(code);
    expect(typeof defined.get("app/card.tsx#Card"), code).toBe("function");
  }, 60_000);

  it("catalog Button is not stolen by another file's local Button", async () => {
    const { code } = await emitProject([
      {
        path: "app/a.tsx",
        source: `import { Button } from "@solidjs/router";
export function A(props: {}) { return <Button>A</Button>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `function Button(props: {}) { return <div>local</div>; }
export function App(props: {}) { return <Button />; }
`,
      },
    ]);
    parseModule(code);
    expect(code).toMatch(/_\$at\(Button,/);
    expect(code).toContain('_$ref("app/main.tsx#Button")');
    const { rendered } = await renderDefinedFromEsm(code);
    expect(rendered.get("app/a.tsx#A"), code).toEqual({
      c: "CATALOG_BUTTON",
      p: { children: "A" },
    });
    expect(rendered.get("app/main.tsx#App"), code).toEqual({
      c: "app/main.tsx#Button",
      p: {},
    });
  }, 120_000);

  it("import { Button as B } is not stolen by another file's local B", async () => {
    const { code } = await emitProject([
      {
        path: "app/a.tsx",
        source: `import { Button as B } from "@solidjs/router";
export function A(props: {}) { return <B>A</B>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `function B(props: {}) { return <div>local</div>; }
export function App(props: {}) { return <B />; }
`,
      },
    ]);
    parseModule(code);
    expect(code).toMatch(/_\$at\(B,/);
    expect(code).toContain('_$ref("app/main.tsx#B")');
    const { rendered } = await renderDefinedFromEsm(code);
    expect(rendered.get("app/a.tsx#A"), code).toEqual({
      c: "CATALOG_BUTTON",
      p: { children: "A" },
    });
    expect(rendered.get("app/main.tsx#App"), code).toEqual({
      c: "app/main.tsx#B",
      p: {},
    });
  }, 120_000);

  it("module-scope JSX of a local Button reads its own slot, not another file's catalog import", async () => {
    const { code, input } = await emitProject([
      {
        path: "app/a.tsx",
        source: `import { Button } from "@solidjs/router";
export function A(props: {}) { return <Button>A</Button>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `function Button(props: {}) { return <div>local</div>; }
const unused = <Button />;
export function App(props: {}) { return <div>ok</div>; }
`,
      },
    ]);
    parseModule(code);
    const { rendered } = await renderDefinedFromEsm(code);
    const unused = input.fileRemaps!.get("app/main.tsx")!.get("unused")!;
    expect(rendered.get("app/main.tsx#<module-scope>"), code).toEqual({
      [unused]: { c: "app/main.tsx#Button", p: {} },
    });
    expect(rendered.get("app/a.tsx#A"), code).toEqual({
      c: "CATALOG_BUTTON",
      p: { children: "A" },
    });
  }, 120_000);

  it("module-scope JSX of an installed component in a data callback keeps the authored import", async () => {
    const { code, input } = await emitProject([
      {
        path: "app/main.tsx",
        source: `import { Button } from "@solidjs/router";
const columns = [{ cell: (text: string) => <Button>{text}</Button> }];
export function App(props: {}) { return <div>{columns[0]!.cell("x")}</div>; }
`,
      },
    ]);
    parseModule(code);
    const { rendered } = await renderDefinedFromEsm(code);
    const columns = input.fileRemaps!.get("app/main.tsx")!.get("columns")!;
    const record = rendered.get("app/main.tsx#<module-scope>") as Record<
      string,
      readonly { cell(text: string): unknown }[]
    >;
    expect(record[columns]![0]!.cell("x"), code).toMatchObject({ c: "CATALOG_BUTTON" });
  }, 120_000);

  it("a module-scope value of a local Button reads its own slot, not another file's catalog import", async () => {
    const { code, input } = await emitProject([
      {
        path: "app/a.tsx",
        source: `import { Button } from "@solidjs/router";
export function A(props: {}) { return <Button>A</Button>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `function Button(props: {}) { return <div>local</div>; }
const held = Button;
export function App(props: {}) { return <div>ok</div>; }
`,
      },
    ]);
    parseModule(code);
    const { rendered } = await renderDefinedFromEsm(code);
    const held = input.fileRemaps!.get("app/main.tsx")!.get("held")!;
    expect(rendered.get("app/main.tsx#<module-scope>"), code).toEqual({
      [held]: "app/main.tsx#Button",
    });
    expect(rendered.get("app/a.tsx#A"), code).toEqual({
      c: "CATALOG_BUTTON",
      p: { children: "A" },
    });
  }, 120_000);

  it("11R6: App({ Card: PROP_CARD }) renders the prop, not a sibling Card", async () => {
    const { code } = await emitProject(
      [
        {
          path: "app/main.tsx",
          source: `function Card(props: {}) { return <div>LOCAL</div>; }
export function App({ Card }: { Card: {} }) {
  return <Card />;
}
`,
        },
      ],
      "todo",
      {
        belowAdmissionSiteFacts: [
          {
            def: "app/main.tsx#Card",
            marker: "<div",
            siteId: "s1",
            head: { kind: "intrinsic", tag: "div" },
          },
          {
            def: "app/main.tsx#App",
            marker: "<Card",
            siteId: "s1",
            head: componentHead("app/main.tsx", "Card"),
          },
        ],
      },
    );
    parseModule(code);
    const app = functionText(
      code,
      code.match(/function App\$[0-9a-f]{8}/)?.[0]?.slice("function ".length) ?? "App",
    );
    expect(app, code).toMatch(/_\$at\(/);
    const got = await invokeDefinedFromEsm(code, "app/main.tsx#App", { Card: "PROP_CARD" });
    expect(got, code).toEqual({ c: "PROP_CARD", p: {} });
  }, 120_000);

  it("11R6: a destructured Button prop does not bind another file's catalog Button", async () => {
    const { code } = await emitProject(
      [
        {
          path: "app/a.tsx",
          source: `import { Button } from "@solidjs/router";
export function A(props: {}) { return <Button>A</Button>; }
`,
        },
        {
          path: "app/main.tsx",
          source: `export function App({ Button }: { Button: {} }) {
  return <Button />;
}
`,
        },
      ],
      "todo",
      {
        belowAdmissionSiteFacts: [
          {
            def: "app/a.tsx#A",
            marker: "<Button",
            siteId: "s1",
            head: componentHead("app/a.tsx", "Button"),
          },
          {
            def: "app/main.tsx#App",
            marker: "<Button",
            siteId: "s1",
            head: componentHead("app/main.tsx", "Button"),
          },
        ],
      },
    );
    parseModule(code);
    const got = await invokeDefinedFromEsm(code, "app/main.tsx#App", { Button: "PROP_BUTTON" });
    expect(got, code).toEqual({ c: "PROP_BUTTON", p: {} });
    const { rendered } = await renderDefinedFromEsm(code);
    expect(rendered.get("app/a.tsx#A"), code).toEqual({
      c: "CATALOG_BUTTON",
      p: { children: "A" },
    });
  }, 120_000);

  it("11R7: App({ App: PROP_APP }) renders the prop, not the wrap slot", async () => {
    const { code } = await emitProject(
      [
        {
          path: "app/main.tsx",
          source: `export function App({ App }: { App: {} }) {
  return <App />;
}
`,
        },
      ],
      "todo",
      {
        belowAdmissionSiteFacts: [
          {
            def: "app/main.tsx#App",
            marker: "<App",
            siteId: "s1",
            head: componentHead("app/main.tsx", "App"),
          },
        ],
      },
    );
    parseModule(code);
    expect(code).not.toContain('_$ref("app/main.tsx#App")');
    const got = await invokeDefinedFromEsm(code, "app/main.tsx#App", { App: "PROP_APP" });
    expect(got, code).toEqual({ c: "PROP_APP", p: {} });
  }, 120_000);

  it("11R7: an inner function App used as a tag evaluates to the inner function", async () => {
    const { code } = await emitProject([
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  function App() {}
  return <App />;
}
`,
      },
    ]);
    parseModule(code);
    expect(code).not.toContain('_$ref("app/main.tsx#App")');
    const got = await invokeDefinedFromEsm(code, "app/main.tsx#App", {});
    expect(got, code).toEqual({ c: expect.any(Function), p: {} });
    expect((got as { c: unknown }).c).not.toBe("app/main.tsx#App");
  }, 120_000);

  it("11R6: unbound <Button /> inside a component is a coded refusal, not another file's catalog import", async () => {
    let caught: unknown;
    try {
      await emitProject(
        [
          {
            path: "app/a.tsx",
            source: `import { Button } from "@solidjs/router";
export function A(props: {}) { return <Button>A</Button>; }
`,
          },
          {
            path: "app/main.tsx",
            source: `export function App(props: {}) { return <Button />; }
`,
          },
        ],
        "todo",
        {
          belowAdmissionSiteFacts: [
            {
              def: "app/a.tsx#A",
              marker: "<Button",
              siteId: "s1",
              head: componentHead("app/a.tsx", "Button"),
            },
            {
              def: "app/main.tsx#App",
              marker: "<Button",
              siteId: "s1",
              head: componentHead("app/main.tsx", "Button"),
            },
          ],
        },
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClientCompileError);
    const err = caught as ClientCompileError;
    expect(err.code).toBe("KST_UNBOUND_COMPONENT_TAG");
    expect(err.fault).toBe("user");
    expect(err.phase).toBe("transform");
    expect(err.message).toMatch(/unbound component tag "Button"/);
    expect(err).toHaveProperty("repair");
    expect(
      (err as ClientCompileError & { repair: { id: string; params: { tag: string } } }).repair,
    ).toEqual({
      id: "bind-or-import-component",
      params: { tag: "Button" },
    });
  }, 120_000);

  it("applyNameRemap rewrites identifier references and bindings, never keys", () => {
    const remap = new Map([
      ["title", "title$abc"],
      ["ROW", "ROW$def"],
      ["ITEMS", "ITEMS$ghi"],
      ["boxed", "boxed$jkl"],
      ["a", "a$11111111"],
      ["b", "b$22222222"],
    ]);
    expect(applyNameRemap("const { title } = ROW;", remap, "s")).toBe(
      "const { title: title$abc } = ROW$def;",
    );
    expect(applyNameRemap("const boxed = { ITEMS: ITEMS };", remap, "s")).toBe(
      "const boxed$jkl = { ITEMS: ITEMS$ghi };",
    );
    expect(applyNameRemap('const first = boxed["ITEMS"];', remap, "s")).toBe(
      'const first = boxed$jkl["ITEMS"];',
    );
    expect(applyNameRemap("const first = boxed.ITEMS;", remap, "s")).toBe(
      "const first = boxed$jkl.ITEMS;",
    );
    expect(applyNameRemap("const [a, b] = [1, 2];", remap, "s")).toBe(
      "const [a$11111111, b$22222222] = [1, 2];",
    );
    expect(applyNameRemap("const o = { ITEMS };", remap, "s")).toBe(
      "const o = { ITEMS: ITEMS$ghi };",
    );
  });

  it("11R8: in-component createSignal survives emitted ESM and the wrap invoke succeeds", async () => {
    const { code } = await emitProject([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
import { Button } from "@solidjs/router";
export function App(props: {}) {
  const [n, setN] = createSignal(0);
  return <Button>{n()}</Button>;
}
`,
      },
    ]);
    parseModule(code);
    expect(code).toMatch(/createSignal\(0\)/);
    const ev = await evaluateAsEsm(code);
    expect(ev.ok, "error" in ev ? ev.error : code).toBe(true);
    const got = await invokeDefinedFromEsm(code, "app/main.tsx#App", {});
    expect(got).toEqual(expect.objectContaining({ c: "CATALOG_BUTTON" }));
  }, 120_000);

  it("emits the original getter through a local return and preserves per-instance callback identity", async () => {
    const { code } = await emitProject([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
export function App(props: { next: string; subscribe: (read: () => string) => () => void }) {
  const [draft, setDraft] = createSignal("");
  function expose() { return draft; }
  const unsubscribe = props.subscribe(expose());
  setDraft(props.next);
  unsubscribe();
  return draft();
}
`,
      },
    ]);
    parseModule(code);
    expect(code).toMatch(/function expose\(\)\s*\{\s*return draft;\s*\}/);
    expect(code).toMatch(/props\.subscribe\(expose\(\)\)/);
    expect(code).not.toMatch(/function expose\(\)\s*\{\s*return draft\(\);\s*\}/);
    expect(code).not.toMatch(/function expose\(\)\s*\{\s*return \(\)\s*=>\s*draft\(\);\s*\}/);
    expect(code).not.toMatch(/props\.subscribe\(draft\(\)\)/);
    expect(code).not.toMatch(/props\.subscribe\(\(\)\s*=>\s*draft\(\)\)/);
    expect(code).toMatch(/createSignal\(""\)/);

    const invoke = await installDefinedFromEsm(code);
    const getters: Array<() => unknown> = [];
    const observations: Array<{ immediate: unknown; later: unknown }> = [];
    const subscribe = (read: () => unknown) => {
      getters.push(read);
      const row = { immediate: read(), later: undefined as unknown };
      observations.push(row);
      return () => {
        row.later = read();
      };
    };

    invoke("app/main.tsx#App", { next: "first", subscribe });
    invoke("app/main.tsx#App", { next: "second", subscribe });

    expect(getters).toHaveLength(2);
    expect(getters[0]).not.toBe(getters[1]);
    expect(observations).toEqual([
      { immediate: "", later: "first" },
      { immediate: "", later: "second" },
    ]);
    expect(getters[0]!()).toBe("first");
    expect(getters[1]!()).toBe("second");
  }, 120_000);

  it("passes compiled-data props by the original reference", async () => {
    const { code } = await emitProject([
      {
        path: "app/list.tsx",
        source: `export function List(props: { rows: AsyncIterable<{ id: string; nested: { title: string } }[]> }) {
  return props.rows;
}
`,
      },
      {
        path: "app/main.tsx",
        source: `import { List } from "./list";
export function App(props: { rows: AsyncIterable<{ id: string; nested: { title: string } }[]> }) {
  return List({ rows: props.rows });
}
`,
      },
    ]);
    parseModule(code);
    expect(code).toMatch(/rows:\s*props\.rows/);
    expect(code).not.toMatch(/JSON\.parse/);
    expect(code).not.toMatch(/structuredClone/);

    const invoke = await installDefinedFromEsm(code);
    const rows = Object.freeze({ identity: "rows-ref" });
    const fromApp = invoke("app/main.tsx#App", { rows });
    const fromList = invoke("app/list.tsx#List", { rows });
    expect(fromApp).toBe(rows);
    expect(fromList).toBe(rows);
    expect(fromApp).toBe(fromList);
  }, 120_000);

  it("compiles a For imported from @solidjs/web, which re-exports solid-js's, as a for site", async () => {
    const { code } = await emitProject([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
import { For } from "@solidjs/web";
export function App(props: {}) {
  const [items] = createSignal([1, 2]);
  return <ul><For each={items()}>{(item) => <li>{item}</li>}</For></ul>;
}
`,
      },
    ]);
    expect(code).toMatch(/_\$at\(For, __SITES\$\w+\.\w+, "for"\)/);
  });

  it("11R10: param/body duplicate binding is KST_DUPLICATE_LOCAL_BINDING at the real path, not KST_CLIENT_COMPILE_FAILED", async () => {
    let caught: unknown;
    try {
      await emitProject([
        {
          path: "app/main.tsx",
          source: `function f(x: number) { const x = 2; return x; }
export function App(props: {}) { return <div>ok</div>; }
`,
        },
      ]);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClientCompileError);
    const err = caught as ClientCompileError;
    expect(err.code).toBe("KST_DUPLICATE_LOCAL_BINDING");
    expect(err.fault).toBe("user");
    expect(err.message).toMatch(/"x"/);
    expect(err.message).toMatch(/app\/main\.tsx/);
    expect(err.message).not.toMatch(/app_main\.tsx_f/);
  }, 60_000);

  it("11R12: applyNameRemap does not remap a library import local", () => {
    const remap = new Map([["createEffect", "createEffect$deadbeef"]]);
    const src = `import { createEffect } from "solid-js";
createEffect(() => {});
`;
    expect(applyNameRemap(src, remap, "s")).toBe(src);
  });

  it("11R13: a shadowed action wrapper does not mask an unprojected server directive", async () => {
    let caught: unknown;
    try {
      await emitProject([
        {
          path: "app/main.tsx",
          source: `export function App(props: {}) {
  function action() { return "AUTHOR-ACTION"; }
  const save = action(async (title: string): Promise<string> => {
    "use server";
    return title;
  });
  return <div>ok</div>;
}
`,
        },
      ]);
    } catch (e) {
      caught = e;
    }
    expect(caught).toMatchObject({ name: "ClientCompileError", code: "KST_CLIENT_COMPILE_FAILED" });
    expect(String(caught)).toContain("unprojected inline-source server function");
  }, 60_000);

  it("11R15: applyNameRemap does not retarget a wrap-injected compiler write", () => {
    const remap = new Map([["_$define", "_$define$deadbeef"]]);
    const src = `export default (client) => {
  const { _$at, _$define, _$ref, _$sites } = client;
  _$define("app/main.tsx#App", App);
};
`;
    expect(applyNameRemap(src, remap, "s")).toBe(src);
  });

  it("11R11: Babel remap matches only a message that starts with Identifier already-declared", () => {
    expect(babelDuplicateBindingName("Identifier 'x' has already been declared. (1:11)")).toBe("x");
    expect(
      babelDuplicateBindingName(
        "Something failed: Identifier 'React' has already been declared because the runtime injected it",
      ),
    ).toBeUndefined();
    expect(babelDuplicateBindingName("Unexpected token (1:4)")).toBeUndefined();
    expect(babelDuplicateBindingName('Duplicate declaration "x"')).toBeUndefined();
  });

  it("11R16: inner function _$at does not steal the site wrapper", async () => {
    const { code } = await emitProject(
      [
        {
          path: "app/main.tsx",
          source: `export function App({ Card }: { Card: {} }) {
  function _$at() { return "AUTHOR-AT"; }
  return <Card />;
}
`,
        },
      ],
      "todo",
      {
        belowAdmissionSiteFacts: [
          {
            def: "app/main.tsx#App",
            marker: "<Card",
            siteId: "s1",
            head: componentHead("app/main.tsx", "Card"),
          },
        ],
      },
    );
    parseModule(code);
    expect(code).toMatch(/function _\$at\(/);
    expect(code).toMatch(/_\$at\$[0-9a-f]{8}\s*\(/);
    const ran = await invokeWithInvokingStubs(code, "app/main.tsx#App", { Card: "PROP-CARD" });
    expect(ran.ok, "error" in ran ? ran.error : code).toBe(true);
    if (!ran.ok) return;
    expect(ran.atCalls.length, code).toBeGreaterThan(0);
    const site = ran.atCalls[0]![1];
    expect(site, code).toEqual(expect.objectContaining({ id: "s0" }));
    expect(ran.value, code).toEqual(
      expect.objectContaining({
        c: expect.objectContaining({ __clientAt: true, target: "PROP-CARD" }),
      }),
    );
  }, 120_000);

  it("11R16: inner __SITES$<tag> does not steal the site record", async () => {
    const tag = declarationTag("app/main.tsx#App");
    const { code } = await emitProject(
      [
        {
          path: "app/main.tsx",
          source: `export function App({ Card }: { Card: {} }) {
  function __SITES$${tag}() { return "AUTHOR-SITES"; }
  return <Card />;
}
`,
        },
      ],
      "todo",
      {
        belowAdmissionSiteFacts: [
          {
            def: "app/main.tsx#App",
            marker: "<Card",
            siteId: "s1",
            head: componentHead("app/main.tsx", "Card"),
          },
        ],
      },
    );
    parseModule(code);
    const ran = await invokeWithInvokingStubs(code, "app/main.tsx#App", { Card: "PROP-CARD" });
    expect(ran.ok, "error" in ran ? ran.error : code).toBe(true);
    expect(ran.atCalls.length, code).toBeGreaterThan(0);
    const site = ran.atCalls[0]![1];
    expect(site, code).not.toBeNull();
    expect(site, code).toEqual(expect.objectContaining({ id: "s0", decl: "App" }));
  }, 120_000);

  it("11R16: computed site-binding name does not steal the wrapper", async () => {
    const tag = declarationTag("app/main.tsx#App");
    const { code } = await emitProject([
      {
        path: "app/main.tsx",
        source: `function Card(props: {}) { return <div>LOCAL</div>; }
export function App(props: {}) {
  function Card$s1$${tag}() { return "AUTHOR-SITE"; }
  return <Card />;
}
`,
      },
    ]);
    parseModule(code);
    expect(code).toMatch(new RegExp(`function Card\\$s1\\$${tag}\\(`));
    const ran = await invokeWithInvokingStubs(code, "app/main.tsx#App", {});
    expect(ran.ok, "error" in ran ? ran.error : code).toBe(true);
    expect(ran.atCalls.length, code).toBeGreaterThan(0);
    if (!ran.ok) return;
    const created = ran.value as { c?: { __clientAt?: boolean } };
    expect(created.c?.__clientAt, code).toBe(true);
  }, 120_000);

  it("11R16: inner _tmpl$$<tag> does not steal the hoisted template", async () => {
    const tag = declarationTag("app/main.tsx#App");
    const { code } = await emitProject([
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  function _tmpl$$${tag}() { return "AUTHOR-TMPL"; }
  return <ul></ul>;
}
`,
      },
    ]);
    parseModule(code);
    const ran = await invokeWithInvokingStubs(code, "app/main.tsx#App", {});
    expect(ran.ok, "error" in ran ? ran.error : code).toBe(true);
    if (!ran.ok) return;
    expect(ran.value, code).not.toBe("AUTHOR-TMPL");
  }, 120_000);

  function admittedOperation(
    project: NormProject,
    over: {
      readonly exportName?: string;
      readonly transport?: "operation" | "query";
      readonly modulePath?: string;
    } = {},
  ) {
    const exportName = over.exportName ?? "fetch";
    const modulePath = over.modulePath ?? "app/api.tsx";
    const declarationId = project.files
      .find((file) => file.path === modulePath)!
      .nf.children.find((node) => node.kind === "FuncDecl" && node.atoms[0] === exportName)!.id;
    const pins = { programId: "program:todo", activationId: "activation:test" } as const;
    const callableVersion = `${exportName}.v1`;
    const transport = over.transport ?? ("operation" as const);
    const callableId = `${modulePath}#${exportName}`;
    const id = nativeServerReferenceIdOf({
      callableId,
      callableVersion,
      transport,
      ...pins,
    });
    return {
      pins,
      references: [
        {
          serverReferenceId: id,
          transport,
          callableId,
          declarationId,
          callableVersion,
          modulePath,
          exportName,
        },
      ],
      bindings: [{ modulePath, exportName, serverReferenceId: id }],
      occurrences: [
        {
          declarationId,
          ownerId: id,
          occurrence: declarationId,
          callableId,
          operationVersion: callableVersion,
        },
      ],
    };
  }

  function mergeAdmitted(
    ...parts: ReturnType<typeof admittedOperation>[]
  ): ReturnType<typeof admittedOperation> {
    return {
      pins: parts[0]!.pins,
      references: parts.flatMap((part) => part.references),
      bindings: parts.flatMap((part) => part.bindings),
      occurrences: parts.flatMap((part) => part.occurrences),
    };
  }

  const T3A_FILES = [
    {
      path: "app/api.tsx",
      source: `export async function fetch(): Promise<string> { "use server"; return "S"; }
`,
    },
    {
      path: "app/main.tsx",
      source: `import { fetch as load } from "./api";
export function App(props: {}) { return <div>{load()}</div>; }
`,
    },
  ];

  function wrapClient(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      _$at() {},
      _$define() {},
      _$ref() {},
      _$sites() {},
      _$import() {},
      _$namespace() {},
      _$track: TRACK,
      ...over,
    };
  }

  function callInitializer(code: string, client: Record<string, unknown>): Record<string, unknown> {
    const ast = parseModuleAst(code, "eval-init.js");
    const sandbox: Record<string, unknown> = {
      Error,
      Object,
      Array,
      console,
      __client: client,
    };
    const cuts: { start: number; end: number; text: string }[] = [];
    for (const stmt of ast.program.body) {
      if (stmt.start == null || stmt.end == null) continue;
      if (stmt.type === "ImportDeclaration") {
        for (const spec of stmt.specifiers) {
          if (
            spec.type !== "ImportSpecifier" &&
            spec.type !== "ImportDefaultSpecifier" &&
            spec.type !== "ImportNamespaceSpecifier"
          ) {
            continue;
          }
          const local = spec.local.name;
          sandbox[local] = /template/i.test(local) ? () => () => ({}) : () => {};
        }
        cuts.push({ start: stmt.start, end: stmt.end, text: "" });
        continue;
      }
      if (stmt.type === "ExportDefaultDeclaration") {
        cuts.push({
          start: stmt.start,
          end: stmt.start + "export default".length,
          text: "const __entry =",
        });
        continue;
      }
      if (stmt.type === "ExportNamedDeclaration" && stmt.declaration) {
        cuts.push({ start: stmt.start, end: stmt.start + "export ".length, text: "" });
      }
    }
    let body = code;
    for (const cut of [...cuts].sort((a, b) => b.start - a.start)) {
      body = `${body.slice(0, cut.start)}${cut.text}${body.slice(cut.end)}`;
    }
    runInNewContext(`${body}\n__entry(__client);`, sandbox);
    return sandbox;
  }

  function closedBindingsOf(code: string): readonly {
    readonly callableKey: string;
  }[] {
    const calls = [...code.matchAll(/\bbind\(\s*(\{[\s\S]*?\})\s*\)/g)];
    expect(calls.length, code).toBeGreaterThan(0);
    return calls.map(
      (call) =>
        Function(`"use strict"; return (${call[1]});`)() as {
          readonly callableKey: string;
        },
    );
  }

  function closedBindingOf(code: string): { readonly callableKey: string } {
    return closedBindingsOf(code)[0]!;
  }

  function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function binderReads(code: string): readonly string[] {
    return (
      code.match(new RegExp(`client\\.${escapeRegExp(ADMITTED_SERVER_OPERATION_BINDER)}`, "g")) ??
      []
    );
  }

  function varDeclOf(code: string, name: string): readonly string[] {
    return code.match(new RegExp(`var ${escapeRegExp(name)};`, "g")) ?? [];
  }

  it("T3A: admitted compiler-mediated import emits a bound operation stub, not a refusal", async () => {
    const project = await projectOf(T3A_FILES);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admittedOperation(project),
    });
    expect(
      (input as { requiresAdmittedServerOperation?: unknown }).requiresAdmittedServerOperation,
    ).toBeUndefined();
    const stub = input.declarations.find((decl) => decl.admittedServerStub !== undefined);
    expect(stub?.admittedServerStub?.emittedName).toMatch(/^fetch\$[0-9a-f]{32}$/);
    const out = await emitRevision(input);
    const code = new TextDecoder().decode(out.cold.bytes);
    parseModule(code);
    expect(
      importSources(code).some((s) =>
        /client-(?:compiler|executor)|@karst\/client-runtime\/image/.test(s),
      ),
    ).toBe(false);
    expect(code).not.toMatch(/import\s*\{[^}]*_\$invokeAdmittedServerOperation/);
    expect(code).not.toMatch(/import\s*\{[^}]*_\$bindAdmittedServerOperation/);
    expect(exportedNames(code).has("_$invokeAdmittedServerOperation")).toBe(false);
    expect(exportedNames(code).has(ADMITTED_SERVER_OPERATION_BINDER)).toBe(false);
    const libraryExports = exportedNames(new TextDecoder().decode(out.library.bytes));
    expect(libraryExports.has("_$invokeAdmittedServerOperation")).toBe(false);
    expect(libraryExports.has(ADMITTED_SERVER_OPERATION_BINDER)).toBe(false);
    expect(libraryExports.has("installAdmittedServerOperationTransport")).toBe(false);
    const binding = closedBindingOf(code);
    expect(Object.keys(binding)).toEqual(["callableKey"]);
    expect(binding).toEqual({
      callableKey: nativeCallableKeyOf({ callableId: "app/api.tsx#fetch", transport: "operation" }),
    });
    expect(binding).toEqual({ callableKey: stub!.admittedServerStub!.callableKey });
    expect(varDeclOf(code, stub!.admittedServerStub!.emittedName)).toHaveLength(1);
    expect(code).toContain("return op;");
    expect(code).not.toMatch(/return function\s*\(\s*\.\.\.args\s*\)/);
    expect(code).not.toMatch(/\barguments\b/);
    expect(code).not.toContain("callableVersion");
    expect(code).not.toContain("programId");
    expect(code).not.toContain("activationId");
    expect(code).not.toContain("ReleaseImageId");
    expect(code).not.toContain("credential");
    expect(code).not.toContain('return "S"');
    expect(code).not.toContain("/_server");
    expect(code).not.toContain("endpoint");
    expect(code).not.toMatch(/var _\$invokeAdmittedServerOperation;/);
    expect(code).not.toMatch(
      /_\$invokeAdmittedServerOperation = client\._\$invokeAdmittedServerOperation/,
    );
    expect(binderReads(code)).toHaveLength(1);
    expect(code.indexOf(`client.${ADMITTED_SERVER_OPERATION_BINDER}`)).toBeGreaterThan(
      code.indexOf("function _$registerClientModule"),
    );
  }, 60_000);

  it("T3A: an exact query-transport record emits the same opaque client stub", async () => {
    const project = await projectOf(T3A_FILES);
    const admitted = admittedOperation(project, { transport: "query" });
    const projected = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admitted,
    });
    expect(
      projected.declarations.find((decl) => decl.admittedServerStub !== undefined),
    ).toMatchObject({
      source: "",
      admittedServerStub: {
        callableKey: nativeCallableKeyOf(admitted.references[0]!),
        binding: { callableKey: nativeCallableKeyOf(admitted.references[0]!) },
      },
    });
    const serverOnly = await projectOf([
      T3A_FILES[0]!,
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) { return <div>ok</div>; }
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project: serverOnly,
      projectId: "todo",
    });
    expect(input.declarations.some((decl) => decl.admittedServerStub !== undefined)).toBe(false);
    const out = await emitRevision(input);
    const code = new TextDecoder().decode(out.cold.bytes);
    parseModule(code);
    expect(code).not.toContain("_$invokeAdmittedServerOperation");
    expect(code).not.toContain(ADMITTED_SERVER_OPERATION_BINDER);
  }, 60_000);

  it("T3A: exact operation and query rows may coexist as opaque stubs", async () => {
    const project = await projectOf([
      {
        path: "app/ops.tsx",
        source: `export async function save(): Promise<string> { "use server"; return "S"; }
`,
      },
      {
        path: "app/reads.tsx",
        source: `export async function list(): Promise<string> { "use server"; return "L"; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { save } from "./ops";
export function App(props: {}) { return <div>{save()}</div>; }
`,
      },
    ]);
    const admitted = mergeAdmitted(
      admittedOperation(project, {
        exportName: "save",
        modulePath: "app/ops.tsx",
      }),
      admittedOperation(project, {
        exportName: "list",
        modulePath: "app/reads.tsx",
        transport: "query",
      }),
    );
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admitted,
    });
    const stubs = input.declarations.filter((row) => row.admittedServerStub !== undefined);
    expect(stubs).toHaveLength(2);
    expect(new Set(stubs.map((row) => row.admittedServerStub!.callableKey))).toEqual(
      new Set(admitted.references.map((row) => nativeCallableKeyOf(row))),
    );
  }, 60_000);

  it("T3A: only the exact module-root operation binding selects authority across lexical shadows", async () => {
    const api = {
      path: "app/api.ts",
      source: `export async function invoke(): Promise<string> { "use server"; return "S"; }
`,
    };
    const shadowCases = [
      {
        label: "component parameter",
        source: `import { invoke } from "./api";
export function App(invoke: (value: string) => string) {
  return <div>{invoke("local")}</div>;
}
`,
      },
      {
        label: "destructured component prop",
        source: `import { invoke } from "./api";
export function App({ invoke }: { invoke: (value: string) => string }) {
  return <div>{invoke("local")}</div>;
}
`,
      },
      {
        label: "component body const",
        source: `import { invoke } from "./api";
export function App(props: {}) {
  const invoke = (value: string) => value;
  return <div>{invoke("local")}</div>;
}
`,
      },
      {
        label: "component body function",
        source: `import { invoke } from "./api";
export function App(props: {}) {
  function invoke(value: string) { return value; }
  return <div>{invoke("local")}</div>;
}
`,
      },
      {
        label: "nested block",
        source: `import { invoke } from "./api";
export function App(props: {}) {
  let value = "";
  if (true) {
    const invoke = (local: string) => local;
    value = invoke("local");
  }
  return <div>{value}</div>;
}
`,
      },
      {
        label: "loop binder",
        source: `import { invoke } from "./api";
export function App(props: {}) {
  let value = "";
  for (const invoke of [(local: string) => local]) value = invoke("local");
  return <div>{value}</div>;
}
`,
      },
      {
        label: "catch binder",
        source: `import { invoke } from "./api";
export function App(props: {}) {
  let value = "";
  try { throw ((local: string) => local); }
  catch (invoke) { value = invoke("local"); }
  return <div>{value}</div>;
}
`,
      },
      {
        label: "ordinary function parameter",
        source: `import { invoke } from "./api";
function helper(invoke: (value: string) => string) { return invoke("local"); }
export function App(props: {}) { return <div>{helper((value) => value)}</div>; }
`,
      },
      {
        label: "arrow parameter",
        source: `import { invoke } from "./api";
const helper = (invoke: (value: string) => string) => invoke("local");
export function App(props: {}) { return <div>{helper((value) => value)}</div>; }
`,
      },
      {
        label: "member property spelling",
        source: `import { invoke } from "./api";
export function App(props: { invoke: (value: string) => string }) {
  return <div>{props.invoke("local")}</div>;
}
`,
      },
    ] as const;
    for (const row of shadowCases) {
      const project = await projectOf([api, { path: "app/main.tsx", source: row.source }], {
        belowAdmissionWithoutCanonicalRoster: true,
      });
      const input = clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        admittedServerReferences: admittedOperation(project, {
          exportName: "invoke",
          modulePath: "app/api.ts",
        }),
      });
      expect(
        input.declarations
          .filter((decl) => decl.def.startsWith("app/main.tsx#"))
          .flatMap((decl) => decl.admittedServerUses ?? []),
        row.label,
      ).toEqual([]);
      const code = new TextDecoder().decode((await emitRevision(input)).cold.bytes);
      parseModule(code);
      // The server module's export record retains its admitted reference;
      // lexical shadows in the client owner still select no operation.
      const stub = input.declarations.find(
        (decl) => decl.admittedServerStub !== undefined,
      )!.admittedServerStub!;
      expect(binderReads(code), row.label).toHaveLength(1);
      expect(closedBindingsOf(code), row.label).toEqual([stub.binding]);
    }
  }, 120_000);

  it("T3A: direct and imported operation uses retain exact authority in .ts and .tsx modules", async () => {
    const importedProject = await projectOf([
      {
        path: "app/api.ts",
        source: `export async function invoke(): Promise<string> { "use server"; return "S"; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { invoke } from "./api";
export function App(props: {}) { return <div>{invoke()}</div>; }
`,
      },
    ]);
    const directProject = await projectOf([
      {
        path: "app/main.tsx",
        source: `export async function invoke(): Promise<string> { "use server"; return "S"; }
export function App(props: {}) { return <div>{invoke()}</div>; }
`,
      },
    ]);
    for (const [label, project, modulePath] of [
      ["imported", importedProject, "app/api.ts"],
      ["direct", directProject, "app/main.tsx"],
    ] as const) {
      const input = clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        admittedServerReferences: admittedOperation(project, {
          exportName: "invoke",
          modulePath,
        }),
      });
      const app = input.declarations.find((decl) => decl.def === "app/main.tsx#App");
      const stub = input.declarations.find((decl) => decl.admittedServerStub !== undefined)!;
      expect(
        app?.admittedServerUses?.map((stub) => stub.callableKey),
        label,
      ).toEqual([stub.admittedServerStub!.callableKey]);
      const code = new TextDecoder().decode((await emitRevision(input)).cold.bytes);
      parseModule(code);
      expect(binderReads(code), label).toHaveLength(1);
    }
  }, 120_000);

  it("T3A: an unrelated free identifier cannot select another file's operation binding", async () => {
    const project = await projectOf([
      {
        path: "app/api.ts",
        source: `export async function save(): Promise<string> { "use server"; return "S"; }
`,
      },
      {
        path: "app/main.tsx",
        source: `const invoke = "unrelated";
export function App(props: {}) { void invoke; return <div>free</div>; }
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admittedOperation(project, {
        exportName: "save",
        modulePath: "app/api.ts",
      }),
    });
    const app = input.declarations.find((decl) => decl.def === "app/main.tsx#App");
    expect(app?.admittedServerUses).toBeUndefined();
    const code = new TextDecoder().decode((await emitRevision(input)).cold.bytes);
    parseModule(code);
    expect(binderReads(code)).toHaveLength(1);
    const stub = input.declarations.find(
      (decl) => decl.admittedServerStub !== undefined,
    )!.admittedServerStub!;
    expect(closedBindingsOf(code)).toEqual([stub.binding]);
  }, 60_000);

  it("T3A: an unrelated local identifier cannot acquire an allocated operation stub spelling", async () => {
    const preferredStubName = `fetch$${createHash("sha256")
      .update("app/api.tsx#fetch", "utf8")
      .digest("hex")
      .slice(0, 32)}`;
    const project = await projectOf([
      T3A_FILES[0]!,
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  const ${preferredStubName} = "local";
  return <div>{${preferredStubName}}</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admittedOperation(project),
    });
    const stub = input.declarations.find(
      (decl) => decl.admittedServerStub !== undefined,
    )?.admittedServerStub;
    expect(stub).toBeDefined();
    expect(stub!.emittedName).toBe(preferredStubName);

    const compiled = await compileRevisionChunks(input);
    expect(
      compiled.chunks.find((chunk) => chunk.slot === input.entry)!.admittedServerStubs,
    ).toEqual([]);
    const code = new TextDecoder().decode((await emitRevision(input)).cold.bytes);
    parseModule(code);
    expect(code).toContain(preferredStubName);
    expect(binderReads(code)).toHaveLength(1);
    expect(closedBindingsOf(code)).toEqual([stub!.binding]);
  }, 60_000);

  it("T3A: a forged authored call cannot reach the binder", async () => {
    const project = await projectOf([
      T3A_FILES[0]!,
      {
        path: "app/main.tsx",
        source: `import { fetch as load } from "./api";
function _$bindAdmittedServerOperation(spec: unknown) { return spec; }
export function App(props: {}) {
  _$bindAdmittedServerOperation({ callableId: "forged", occurrence: { ownerId: "x", declaration: "y" } });
  return <div>{load()}</div>;
}
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admittedOperation(project),
    });
    const out = await emitRevision(input);
    const code = new TextDecoder().decode(out.cold.bytes);
    parseModule(code);
    expect(code).toMatch(/callableId:\s*"forged"/);
    expect(code).not.toMatch(
      new RegExp(
        `client\\.${escapeRegExp(ADMITTED_SERVER_OPERATION_BINDER)}\\([\\s\\S]*callableId:\\s*"forged"`,
      ),
    );
    expect(code).toMatch(/\(function\s*\(\s*bind\s*\)/);
    expect(closedBindingOf(code).callableKey).toBe(
      input.declarations.find((decl) => decl.admittedServerStub !== undefined)!.admittedServerStub!
        .callableKey,
    );
  }, 60_000);

  it("T3A: exact reserved binder spelling compiles without recursion", async () => {
    const exportName = ADMITTED_SERVER_OPERATION_BINDER;
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `export async function ${exportName}(): Promise<string> { "use server"; return "S"; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { ${exportName} as load } from "./api";
export function App(props: {}) { return <div>{load()}</div>; }
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admittedOperation(project, { exportName }),
    });
    const stub = input.declarations.find((decl) => decl.admittedServerStub !== undefined);
    expect(stub?.admittedServerStub?.emittedName).not.toBe(exportName);
    expect(stub?.admittedServerStub?.emittedName).toMatch(
      new RegExp(`^${escapeRegExp(exportName)}\\$[0-9a-f]{32}$`),
    );
    const code = new TextDecoder().decode((await emitRevision(input)).cold.bytes);
    parseModule(code);
    expect(varDeclOf(code, stub!.admittedServerStub!.emittedName)).toHaveLength(1);
    expect(binderReads(code)).toHaveLength(1);
    expect(closedBindingOf(code).callableKey).toBe(stub!.admittedServerStub!.callableKey);
    expect(varDeclOf(code, exportName)).toHaveLength(0);
  }, 60_000);

  it("T3A: same-name cross-module exports bind once each under distinct allocated names", async () => {
    const project = await projectOf([
      {
        path: "app/api.tsx",
        source: `export async function save(): Promise<string> { "use server"; return "A"; }
`,
      },
      {
        path: "app/helper.tsx",
        source: `function save() { return "B"; }
export function Helper(props: {}) { return <span>{save()}</span>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { save } from "./api";
export function App(props: {}) { return <div>{save()}</div>; }
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admittedOperation(project, {
        exportName: "save",
        modulePath: "app/api.tsx",
      }),
    });
    const stub = input.declarations.find((decl) => decl.admittedServerStub !== undefined);
    const helperSave = input.fileRemaps?.get("app/helper.tsx")?.get("save");
    expect(stub?.admittedServerStub?.emittedName).toMatch(/^save\$[0-9a-f]{32}$/);
    expect(helperSave).toMatch(/^save\$[0-9a-f]{32}$/);
    expect(helperSave).not.toBe(stub?.admittedServerStub?.emittedName);
    const code = new TextDecoder().decode((await emitRevision(input)).cold.bytes);
    parseModule(code);
    expect(binderReads(code)).toHaveLength(1);
    expect(varDeclOf(code, stub!.admittedServerStub!.emittedName)).toHaveLength(1);
    expect(closedBindingOf(code).callableKey).toBe(stub!.admittedServerStub!.callableKey);
    expect(code).toContain(helperSave);
  }, 60_000);

  it("T3A: missing binder throws KST_SERVER_TRANSPORT_UNAVAILABLE at initializer before authored define", async () => {
    const project = await projectOf(T3A_FILES);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admittedOperation(project),
    });
    const stub = input.declarations.find((decl) => decl.admittedServerStub !== undefined)!;
    const code = new TextDecoder().decode((await emitRevision(input)).cold.bytes);
    let defined = false;
    let threw: unknown;
    try {
      callInitializer(
        code,
        wrapClient({
          _$define() {
            defined = true;
          },
        }),
      );
    } catch (e) {
      threw = e;
    }
    expect(threw).toEqual(ADMITTED_SERVER_OPERATION_BINDER_REFUSAL);
    expect(defined).toBe(false);

    let forwarded: unknown;
    const sandbox = callInitializer(
      code,
      wrapClient({
        [ADMITTED_SERVER_OPERATION_BINDER](binding: unknown) {
          return (...args: unknown[]) => {
            forwarded = { binding, args };
            return args;
          };
        },
      }),
    );
    const bound = sandbox[stub.admittedServerStub!.emittedName];
    expect(typeof bound).toBe("function");
    (bound as (...args: unknown[]) => unknown)(1, "x");
    expect(forwarded).toEqual({
      binding: { callableKey: stub.admittedServerStub!.callableKey },
      args: [1, "x"],
    });
  }, 60_000);

  it("T3A: same authored/server spelling remaps without recursion or unbound imports", async () => {
    const project = await projectOf([
      T3A_FILES[0]!,
      {
        path: "app/main.tsx",
        source: `import { fetch } from "./api";
export function App(props: {}) { return <div>{fetch()}</div>; }
`,
      },
    ]);
    const input = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      admittedServerReferences: admittedOperation(project),
    });
    const stub = input.declarations.find((decl) => decl.admittedServerStub !== undefined)!;
    const code = new TextDecoder().decode((await emitRevision(input)).cold.bytes);
    parseModule(code);
    expect(varDeclOf(code, stub.admittedServerStub!.emittedName)).toHaveLength(1);
    expect(code).toContain(stub.admittedServerStub!.emittedName);
    expect(code).not.toMatch(
      new RegExp(
        `${escapeRegExp(stub.admittedServerStub!.emittedName)}\\s*=\\s*${escapeRegExp(stub.admittedServerStub!.emittedName)}`,
      ),
    );
    expect(input.fileRemaps?.get("app/main.tsx")?.get("fetch")).toBe(
      stub.admittedServerStub!.emittedName,
    );
  }, 60_000);

  it("11R16: JSX without the canonical authored-site roster refuses at transform", async () => {
    await expect(
      emitRevision(
        inputWithoutCanonicalRoster(
          [
            {
              def: "app/main.tsx#App",
              source: `import { Button } from "@solidjs/router";
function App(props) { return <Button>ok</Button>; }
`,
              nfIdOf,
            },
          ],
          { foreignSpecifiers: ["@solidjs/router", "solid-js"] },
        ),
      ),
    ).rejects.toMatchObject({
      code: CLIENT_COMPILE_CODE,
      phase: "transform",
      message: expect.stringContaining("canonical authored-site roster omitted"),
    });
  }, 60_000);

  it("11R16: merge parse failure still carries report-system-fault", async () => {
    try {
      await mergeImports([
        `export default (client) => {
  const { _$at, _$define, _$ref, _$sites } = client;
  const <<<
};
`,
      ]);
      throw new Error("expected merge to refuse");
    } catch (e) {
      expect(e).toBeInstanceOf(ClientCompileError);
      const err = e as ClientCompileError;
      expect(err.code).toBe(CLIENT_COMPILE_CODE);
      expect(err.repair.id).toBe("report-system-fault");
      expect(err.repair.params).toEqual({ slot: "<merge>", phase: "imports" });
    }
  });

  it("11R17: occupied _$define still defines the wrap component", async () => {
    const { code } = await emitProject([
      {
        path: "app/main.tsx",
        source: `export function App(props: {}) {
  function _$define() { throw new Error("AUTHOR-DEFINE"); }
  return <div>ok</div>;
}
`,
      },
    ]);
    parseModule(code);
    expect(code).toMatch(/_\$define\("app\/main\.tsx#App"/);
    expect(code).not.toMatch(/_\$define\$[0-9a-f]{8}/);
    const ran = await invokeWithInvokingStubs(code, "app/main.tsx#App", {});
    expect(ran.ok, "error" in ran ? ran.error : code).toBe(true);
    expect(
      ran.defineCalls.some((args) => args[0] === "app/main.tsx#App"),
      code,
    ).toBe(true);
    expect(typeof ran.defineCalls.find((args) => args[0] === "app/main.tsx#App")?.[1]).toBe(
      "function",
    );
  }, 120_000);

  it("11R17: occupied _$sites still installs the site table", async () => {
    const { code } = await emitProject(
      [
        {
          path: "app/main.tsx",
          source: `export function App({ Card }: { Card: {} }) {
  function _$sites() { throw new Error("AUTHOR-SITES"); }
  return <Card />;
}
`,
        },
      ],
      "todo",
      {
        belowAdmissionSiteFacts: [
          {
            def: "app/main.tsx#App",
            marker: "<Card",
            siteId: "s1",
            head: componentHead("app/main.tsx", "Card"),
          },
        ],
      },
    );
    parseModule(code);
    expect(code).toMatch(/_\$sites\("app\/main\.tsx#App"/);
    expect(code).not.toMatch(/_\$sites\$[0-9a-f]{8}/);
    const ran = await invokeWithInvokingStubs(code, "app/main.tsx#App", { Card: "PROP-CARD" });
    expect(ran.ok, "error" in ran ? ran.error : code).toBe(true);
    expect(ran.sitesCalls.length, code).toBeGreaterThan(0);
    expect(ran.sitesCalls[0]![0]).toBe("app/main.tsx#App");
    expect(
      ran.defineCalls.some((args) => args[0] === "app/main.tsx#App"),
      code,
    ).toBe(true);
  }, 120_000);

  it("11R17: occupied _$ref is aliased (not lumped with wrap-tail writes)", async () => {
    const { code } = await emitProject([
      {
        path: "app/card.tsx",
        source: `export function Card(props: {}) { return <div>c</div>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { Card } from "./card";
export function App(props: {}) {
  function _$ref() { throw new Error("AUTHOR-REF"); }
  return <Card />;
}
`,
      },
    ]);
    parseModule(code);
    expect(code).toMatch(/const _\$ref\$[0-9a-f]{8} = _\$ref/);
    const ran = await invokeWithInvokingStubs(code, "app/main.tsx#App", {});
    expect(ran.ok, "error" in ran ? ran.error : code).toBe(true);
    expect(ran.atCalls.length, code).toBeGreaterThan(0);
  }, 120_000);

  it("11R17: colliding var _tmpl$$tag is allocated, not last-win", async () => {
    const row = "app/p543.tsx#Row";
    const tile = "app/p1216.tsx#Tile";
    expect(declarationTag(row)).toBe(declarationTag(tile));
    const { code } = await emitProject([
      {
        path: "app/p543.tsx",
        source: `export function Row(props: {}) { return <ul></ul>; }
`,
      },
      {
        path: "app/p1216.tsx",
        source: `export function Tile(props: {}) { return <div>X</div>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { Row } from "./p543";
import { Tile } from "./p1216";
export function App(props: {}) {
  return <div><Row /><Tile /></div>;
}
`,
      },
    ]);
    parseModule(code);
    const vars = [...code.matchAll(/var ((?:_\$)?_tmpl\$\$[A-Za-z0-9]+)/g)].map((m) => m[1]!);
    expect(new Set(vars).size, code).toBe(vars.length);
    expect(vars.length, code).toBeGreaterThanOrEqual(2);
    const rowUse = code.match(
      /function Row\$[0-9a-f]{8}[\s\S]*?_\$getNextElement\(((?:_\$)?_tmpl\$\$[A-Za-z0-9]+)\)/,
    );
    const tileUse = code.match(
      /function Tile\$[0-9a-f]{8}[\s\S]*?_\$getNextElement\(((?:_\$)?_tmpl\$\$[A-Za-z0-9]+)\)/,
    );
    expect(rowUse?.[1], code).toBeDefined();
    expect(tileUse?.[1], code).toBeDefined();
    expect(rowUse![1], code).not.toBe(tileUse![1]);
    const rowRan = await invokeWithInvokingStubs(code, "app/p543.tsx#Row", {});
    expect(rowRan.ok, "error" in rowRan ? rowRan.error : code).toBe(true);
    const tileRan = await invokeWithInvokingStubs(code, "app/p1216.tsx#Tile", {});
    expect(tileRan.ok, "error" in tileRan ? tileRan.error : code).toBe(true);
  }, 120_000);

  it("11R17: production capitalized JSX nfId exact-start hits", async () => {
    const shapes: ReadonlyArray<ReadonlyArray<{ readonly path: string; readonly source: string }>> =
      [
        [
          {
            path: "app/card.tsx",
            source: `export function Card(props: {}) { return <div>c</div>; }\n`,
          },
          {
            path: "app/main.tsx",
            source: `import { Card } from "./card";
export function App(props: {}) { return <div><Card /><Card /></div>; }
`,
          },
        ],
        [
          {
            path: "app/card.tsx",
            source: `export function Card(props: {}) { return <div>c</div>; }\n`,
          },
          {
            path: "app/inner.tsx",
            source: `export function Inner(props: {}) { return <div>i</div>; }\n`,
          },
          {
            path: "app/main.tsx",
            source: `import { Card } from "./card";
import { Inner } from "./inner";
export function App(props: {}) {
  return <div><Card /><Inner /></div>;
}
`,
          },
        ],
        [
          {
            path: "app/card.tsx",
            source: `export function Card(props: {}) { return <div>c</div>; }\n`,
          },
          {
            path: "app/inner.tsx",
            source: `export function Inner(props: {}) { return <div>i</div>; }\n`,
          },
          {
            path: "app/main.tsx",
            source: `import { createSignal } from "solid-js";
import { Show } from "solid-js";
import { Card } from "./card";
import { Inner } from "./inner";
export function App(props: {}) {
  const [on, setOn] = createSignal(true);
  return <Show when={on()} fallback={<Card />}><Inner /></Show>;
}
`,
          },
        ],
        [
          {
            path: "app/main.tsx",
            source: `export function App(props: {}) { return <div>ok</div>; }
`,
          },
        ],
        [
          {
            path: "app/main.tsx",
            source: `export function Card(props: {}) { return <div>c</div>; }
export function App(props: {}) { return <Card />; }
`,
          },
        ],
        [
          {
            path: "app/row.tsx",
            source: `export function Row(props: {}) { return <li>r</li>; }\n`,
          },
          {
            path: "app/main.tsx",
            source: `import { createSignal } from "solid-js";
import { For } from "solid-js";
import { Row } from "./row";
export function App(props: {}) {
  const [items, setItems] = createSignal([1]);
  return <For each={items()} keyed={(item) => item}>{(item) => <Row />}</For>;
}
`,
          },
        ],
      ];
    let exact = 0;
    let miss = 0;
    let total = 0;
    for (const files of shapes) {
      const { input } = await emitProject([...files]);
      for (const decl of input.declarations) {
        if (decl.placement === "scope") continue;
        const ast = parseSync(decl.source, {
          babelrc: false,
          configFile: false,
          sourceType: "module",
          filename: `${decl.def}.tsx`,
          parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
        });
        if (ast == null) throw new Error("parse failed");
        const visit = (node: { type: string }): void => {
          const rec = node as {
            type: string;
            openingElement?: { name?: { type: string; name?: string } };
            loc?: { start: { line: number; column: number } } | null;
          };
          if (node.type === "JSXElement" && rec.openingElement?.name?.type === "JSXIdentifier") {
            const tag = rec.openingElement.name.name ?? "";
            const first = tag.charAt(0);
            if (first !== "" && first !== first.toLowerCase() && rec.loc != null) {
              total += 1;
              const line = rec.loc.start.line;
              const column = rec.loc.start.column + 1;
              const nf = decl.nfIdOf(line, column);
              if (
                nf !== undefined &&
                typeof nf !== "string" &&
                nf.startLine === line &&
                nf.startColumn === column &&
                nf.id.trim() !== ""
              ) {
                exact += 1;
              } else {
                miss += 1;
              }
            }
          }
          for (const value of Object.values(node)) {
            if (Array.isArray(value)) {
              for (const el of value) {
                if (el && typeof el === "object" && "type" in el) visit(el as { type: string });
              }
            } else if (value && typeof value === "object" && "type" in value) {
              visit(value as { type: string });
            }
          }
        };
        visit(ast.program as unknown as { type: string });
      }
    }
    expect({ exact, miss, total }).toEqual({ exact: total, miss: 0, total });
    expect(total).toBeGreaterThanOrEqual(10);
  }, 120_000);

  it("11R18: author Foo$s1$deadbeef is KST_UNBOUND_COMPONENT_TAG or a real site; Foo stays KST_UNBOUND_COMPONENT_TAG", async () => {
    let unboundFoo: unknown;
    try {
      await emitProject(
        [
          {
            path: "app/main.tsx",
            source: `export function App(props: {}) { return <Foo />; }
`,
          },
        ],
        "todo",
        {
          belowAdmissionSiteFacts: [
            {
              def: "app/main.tsx#App",
              marker: "<Foo",
              siteId: "s1",
              head: componentHead("app/main.tsx", "Foo"),
            },
          ],
        },
      );
    } catch (e) {
      unboundFoo = e;
    }
    expect(unboundFoo).toBeInstanceOf(ClientUnboundTagError);
    expect((unboundFoo as ClientUnboundTagError).code).toBe(CLIENT_UNBOUND_TAG_CODE);

    let lookalike: unknown;
    try {
      await emitProject(
        [
          {
            path: "app/main.tsx",
            source: `export function App(props: {}) { return <Foo$s1$deadbeef />; }
`,
          },
        ],
        "todo",
        {
          belowAdmissionSiteFacts: [
            {
              def: "app/main.tsx#App",
              marker: "<Foo$s1$deadbeef",
              siteId: "s1",
              head: componentHead("app/main.tsx", "Foo$s1$deadbeef"),
            },
          ],
        },
      );
    } catch (e) {
      lookalike = e;
    }
    expect(lookalike).toBeInstanceOf(ClientUnboundTagError);
    expect((lookalike as ClientUnboundTagError).code).toBe(CLIENT_UNBOUND_TAG_CODE);
    expect((lookalike as ClientUnboundTagError).repair.params.tag).toBe("Foo$s1$deadbeef");

    const bound = await emitProject([
      {
        path: "app/main.tsx",
        source: `export function Foo$s1$deadbeef(props: {}) { return <div>x</div>; }
export function App(props: {}) { return <Foo$s1$deadbeef />; }
`,
      },
    ]);
    const appSites = bound.out.sites.get("app/main.tsx#App");
    expect(appSites, bound.code).toBeDefined();
    expect(Object.keys(appSites!).length, bound.code).toBeGreaterThan(0);
    expect(bound.code).toMatch(/_\$at\(/);
    const ev = await evaluateAsEsm(bound.code);
    expect(ev.ok, "error" in ev ? ev.error : bound.code).toBe(true);
  }, 120_000);

  it("11R19: colliding-tag consts, beside a module-scope for-of occupant, render each file's own value", async () => {
    expect(declarationTag("app/f16124.tsx#foo")).toBe("0a67e8dc");
    expect(declarationTag("app/f21501.tsx#foo")).toBe("0a67e8dc");
    const { code, input } = await emitProject([
      {
        path: "app/f16124.tsx",
        source: `const foo = "A-foo";
export function N16124(props: {}) { return <div>{foo}</div>; }
`,
      },
      {
        path: "app/f21501.tsx",
        source: `const foo = "B-foo";
for (const _$foo$0a67e8dc of ["L1"]) { void _$foo$0a67e8dc; }
export function N21501(props: {}) { return <div>{foo}</div>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { N16124 } from "./f16124";
import { N21501 } from "./f21501";
export function App(props: {}) { return <div><N16124 /><N21501 /></div>; }
`,
      },
    ]);
    const remapA = input.fileRemaps?.get("app/f16124.tsx")?.get("foo");
    const remapB = input.fileRemaps?.get("app/f21501.tsx")?.get("foo");
    expect(remapA, "allocator must name file A's foo").toBeDefined();
    expect(remapB, "allocator must name file B's foo").toBeDefined();
    expect(remapA).not.toBe(remapB);
    expect(remapB).not.toBe("_$foo$0a67e8dc");
    expect(code).toContain(`${remapA} = "A-foo"`);
    expect(code).toContain(`${remapB} = "B-foo"`);
    expect(code).toMatch(/for \(const _\$foo\$0a67e8dc of/);
    const a = await invokeWithInvokingStubs(code, "app/f16124.tsx#N16124", {});
    const b = await invokeWithInvokingStubs(code, "app/f21501.tsx#N21501", {});
    expect(a.ok, "error" in a ? a.error : code).toBe(true);
    expect(b.ok, "error" in b ? b.error : code).toBe(true);
    expect(a.inserted, code).toEqual(["A-foo"]);
    expect(b.inserted, code).toEqual(["B-foo"]);
  }, 120_000);

  it("11R19: merge occupancy sees a module-scope for-of binder", async () => {
    const wrap = `export default (client) => {
  const { _$at, _$define, _$ref, _$sites } = client;
};
`;
    const { code } = await mergeImports([
      `const foo$0a67e8dc = "A-foo";\n${wrap}`,
      `const foo$0a67e8dc = "B-foo";\nfor (const _$foo$0a67e8dc of ["L1"]) { void _$foo$0a67e8dc; }\n${wrap}`,
    ]);
    expect(code).toContain(`const foo$0a67e8dc = "A-foo"`);
    expect(code).toContain(`const _$foo$0a67e8dc2 = "B-foo"`);
    expect(code).toMatch(/for \(const _\$foo\$0a67e8dc of/);
    expect(code).not.toMatch(/const _\$foo\$0a67e8dc = "B-foo"/);

    // Chunk scans are cached by text; allocation still follows the current chunk order.
    const chunkA = `const foo$0a67e8dc = "A-foo";\n${wrap}`;
    const chunkB = `const foo$0a67e8dc = "B-foo";\nfor (const _$foo$0a67e8dc of ["L1"]) { void _$foo$0a67e8dc; }\n${wrap}`;
    const swapped = (await mergeImports([chunkB, chunkA])).code;
    expect(swapped).toContain(`const foo$0a67e8dc = "B-foo"`);
    expect(swapped).not.toContain(`const foo$0a67e8dc = "A-foo"`);
    expect((await mergeImports([chunkA, chunkB])).code).toBe(code);
  });

  it("11R19: author Bar$s1$e55d0bc1 beside Bar is KST_UNBOUND_COMPONENT_TAG, not one site for two elements", async () => {
    expect(declarationTag("app/main.tsx#App")).toBe("e55d0bc1");
    let caught: unknown;
    try {
      await emitProject(
        [
          {
            path: "app/main.tsx",
            source: `import { Button as Bar } from "@solidjs/router";
export function App(props: {}) {
  return <div><Bar /><Bar$s1$e55d0bc1 /></div>;
}
`,
          },
        ],
        "todo",
        {
          belowAdmissionSiteFacts: [
            {
              def: "app/main.tsx#App",
              marker: "<div",
              siteId: "s0",
              head: { kind: "intrinsic", tag: "div" },
            },
            {
              def: "app/main.tsx#App",
              marker: "<Bar ",
              siteId: "s1",
              head: componentHead("app/main.tsx", "Bar"),
            },
            {
              def: "app/main.tsx#App",
              marker: "<Bar$s1$e55d0bc1",
              siteId: "s2",
              head: componentHead("app/main.tsx", "Bar$s1$e55d0bc1"),
            },
          ],
        },
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ClientUnboundTagError);
    const err = caught as ClientUnboundTagError;
    expect(err.code).toBe(CLIENT_UNBOUND_TAG_CODE);
    expect(err.repair.params.tag).toBe("Bar$s1$e55d0bc1");
  }, 120_000);

  it("11R19: author module-scope _$define keeps its binding; client control still remaps", async () => {
    const define = await emitProject([
      {
        path: "app/main.tsx",
        source: `function _$define() { return "AUTHOR__$define"; }
export function App(props: {}) { return <div>{_$define}</div>; }
`,
      },
    ]);
    parseModule(define.code);
    expect(define.input.fileRemaps?.get("app/main.tsx")?.get("_$define")).toBeDefined();
    const defRan = await invokeWithInvokingStubs(define.code, "app/main.tsx#App", {});
    expect(defRan.ok, "error" in defRan ? defRan.error : define.code).toBe(true);
    expect(defRan.inserted, define.code).toEqual(["AUTHOR__$define"]);
    expect(
      defRan.defineCalls.filter((args) => args[0] === "app/main.tsx#App"),
      define.code,
    ).toHaveLength(1);

    const client = await emitProject([
      {
        path: "app/main.tsx",
        source: `function client() { return "AUTHOR_client"; }
export function App(props: {}) { return <div>{client}</div>; }
`,
      },
    ]);
    const clientRan = await invokeWithInvokingStubs(client.code, "app/main.tsx#App", {});
    expect(clientRan.ok, "error" in clientRan ? clientRan.error : client.code).toBe(true);
    expect(clientRan.inserted, client.code).toEqual(["AUTHOR_client"]);
  }, 120_000);

  it("a wrap collision may rename cold bytes while the one-chunk delta stays unrenamed", async () => {
    const first = "app/first.tsx#First";
    const second = "app/second.tsx#Second";
    const input = belowAdmissionSiteInputOf(
      [
        { def: first, source: `function Same() { return <div>first</div>; }\n`, nfIdOf },
        { def: second, source: `function Same() { return <div>second</div>; }\n`, nfIdOf },
      ],
      [
        {
          def: first,
          marker: "<div",
          siteId: "s1",
          contentId: `b3:${"1".repeat(64)}`,
          head: { kind: "intrinsic", tag: "div" },
        },
        {
          def: second,
          marker: "<div",
          siteId: "s1",
          contentId: `b3:${"2".repeat(64)}`,
          head: { kind: "intrinsic", tag: "div" },
        },
      ],
      { entry: first },
    );
    const cold = await emitRevision(input);
    const coldCode = new TextDecoder().decode(cold.cold.bytes);
    const deltaCode = new TextDecoder().decode((await linkedDelta(input, cold, second)).bytes);

    expect(deltaCode).toMatch(
      new RegExp(`_\\$define\\(${JSON.stringify(second)}, _track\\$\\w+\\.d\\(Same\\)\\)`),
    );
    expect(coldCode).not.toMatch(
      new RegExp(`_\\$define\\(${JSON.stringify(second)}, _track\\$\\w+\\.d\\(Same\\)\\)`),
    );
    expect(coldCode).toMatch(
      new RegExp(`_\\$define\\(${JSON.stringify(second)}, _track\\$\\w+\\.d\\(_\\$Same`),
    );
  }, 120_000);

  it("differential v1/v2/v3 retain slot ids and project each canonical component-site token", async () => {
    const revisions = await Promise.all(
      (["main.tsx", "main.v2.tsx", "main.v3.tsx"] as const).map(emitDifferentialRevision),
    );
    const slotIds = revisions.map(({ input }) => input.declarations.map((decl) => decl.def).sort());
    expect(slotIds[1]).toEqual(slotIds[0]);
    expect(slotIds[2]).toEqual(slotIds[0]);
    const emittedSiteIds = revisions.map(({ out }) =>
      [...out.sites]
        .map(([slot, table]) => [slot, Object.keys(table).sort()] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    const canonicalComponentSiteIds = revisions.map(({ input, out }) =>
      [...out.sites.keys()]
        .map((slot) => {
          const declaration = input.declarations.find((candidate) => candidate.def === slot)!;
          return [
            slot,
            (declaration.authoredSites ?? [])
              .filter((site) => site.head.kind === "component" || site.head.kind === "control-flow")
              .map((site) => site.ref.siteId)
              .sort(),
          ] as const;
        })
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    expect(emittedSiteIds).toEqual(canonicalComponentSiteIds);
  }, 180_000);

  // These cases assert the sidecar table is joinable through the composed
  // map: a planted throw at an authored span maps to the SiteRecord that
  // names that node. They do not assert that the client joins a runtime
  // stack frame — that reporter is unbuilt. wrapBody records the slot
  // only. Frame→site joining is later work; the production hook is the
  // haltReactivity install, a 2b fork change.
  it("a planted throw at an authored span maps to that node's SiteRecord, not a sibling", async () => {
    const src = `import { Show } from "solid-js";
function TaskList(props) {
  return (
    <>
      <Show when={true}><span>keep</span></Show>
      <Show when={(() => { throw props.planted; })()}>
        <ul></ul>
      </Show>
    </>
  );
}
`;
    const planted = Object.assign(new Error("planted-tier2"), {
      code: "KST_PARSE_ERROR",
      fault: "user" as const,
      repair: { id: "fix-parse-error", params: {} },
    });
    const out = await emitRevision(
      belowAdmissionSiteInputOf(
        [{ def: DEF, source: src, nfIdOf }],
        [
          {
            def: DEF,
            marker: "<>",
            siteId: "s0",
            contentId: `b3:${"0".repeat(64)}`,
            head: { kind: "fragment" },
          },
          {
            def: DEF,
            marker: "<Show",
            siteId: "s1",
            contentId: `b3:${"1".repeat(64)}`,
            head: { kind: "control-flow", binding: "Show" },
          },
          {
            def: DEF,
            marker: "<span",
            siteId: "s2",
            contentId: `b3:${"2".repeat(64)}`,
            head: { kind: "intrinsic", tag: "span" },
          },
          {
            def: DEF,
            marker: "<Show",
            nth: 1,
            siteId: "s3",
            contentId: `b3:${"3".repeat(64)}`,
            head: { kind: "control-flow", binding: "Show" },
          },
          {
            def: DEF,
            marker: "<ul",
            siteId: "s4",
            contentId: `b3:${"4".repeat(64)}`,
            head: { kind: "intrinsic", tag: "ul" },
          },
        ],
        { authoredSourceMaps: true, sourceOrigins: belowAdmissionIdentityOrigins(DEF, src) },
      ),
    );
    const code = new TextDecoder().decode(out.cold.bytes);
    const table = out.sites.get(DEF);
    expect(table, "Show sites must be minted").toBeDefined();
    const sites = Object.values(table!);
    expect(sites.length, "negative control: at least two sites").toBeGreaterThanOrEqual(2);

    const store = installClientExecution();
    setSiteModuleUrl(out.cold.url);
    store._$sites(DEF, table!);

    let thrown: unknown;
    try {
      forceReturnedTree(await invokeDefinedFromEsm(code, DEF, { planted }));
    } catch (e) {
      thrown = e;
    }
    expect(thrown, "lowered body must throw the planted object").toBe(planted);

    const lines = code.split("\n");
    const throwIdx = lines.findIndex((l) => /\bthrow\b/.test(l) && /planted/.test(l));
    expect(throwIdx, `throw not in emitted body:\n${code}`).toBeGreaterThan(-1);
    const throwCol = lines[throwIdx]!.search(/\bthrow\b/);
    const map = out.cold.map;
    expect(map).toBeDefined();
    const orig = originalPositionFor(map!, throwIdx + 1, throwCol);
    expect(orig, "composed map must join the planted throw").toBeDefined();
    const expected = sites.find((s) => spanContains(s.span, orig!.line, orig!.column + 1));
    expect(expected, "some minted site must cover the mapped throw").toBeDefined();
    expect(expected!.id, "the covered site must not be the first listed sibling").not.toBe(
      sites[0]!.id,
    );

    const joined = resolveSite(out.cold.url, orig!.line, orig!.column + 1);
    expect(joined?.record.id).toBe(expected!.id);
    expect(joined?.record.nfId).toBe(expected!.nfId);
    expect(joined?.record.decl).toBe("TaskList");
    expect(joined?.slot).toBe(DEF);
    store.dispose();
  }, 60_000);
});

describe("ordinary catalog ecosystem bundle", () => {
  const CATALOG_SPECIFIER = "@solidjs/router";

  function storedDialogExample(): string {
    const entry = solidCatalogCanonicalKnowledge.entries.find(
      (row) => row.id === "example/dialog-minimal",
    );
    const example = entry?.examples[0];
    if (example === undefined) throw new Error("missing stored Dialog example");
    return example;
  }

  function retainedStage4bDialogExample(): string {
    const selected = storedDialogExample();
    const donor = selected.replace('from "karst/catalog"', `from "${CATALOG_SPECIFIER}"`);
    if (donor === selected) throw new Error("stored Dialog example has no selected catalog import");
    return donor;
  }

  it("the ordinary ecosystem bundle resolves the real workspace catalog and caches by specifier", async () => {
    const first = await buildEcosystemBundle({
      specifiers: [CATALOG_SPECIFIER],
      dev: false,
    });
    const second = await buildEcosystemBundle({
      specifiers: [CATALOG_SPECIFIER],
      dev: false,
    });
    expect(second.hash).toBe(first.hash);
    const eco = new TextDecoder().decode(first.bytes);
    expect(eco).not.toMatch(/\b(?:from\s*|import\s*\()\s*["']@solidjs\/router["']/u);
    expect(eco.length).toBeGreaterThan(0);
  }, 120_000);

  it("authored import tables rewrite the catalog specifier onto the ordinary ecosystem module", async () => {
    const source = retainedStage4bDialogExample();
    const emitted = await emitRevision(
      inputOf([{ def: "app/main.tsx#DialogExample", source, nfIdOf }], {
        foreignSpecifiers: [CATALOG_SPECIFIER, "solid-js"],
        authoredImportTables: [
          {
            importerIdentity: "module:app/main.tsx",
            importer: "app/main.tsx",
            entries: [
              {
                authoredSpecifier: CATALOG_SPECIFIER,
                target: { kind: "module", specifier: CATALOG_SPECIFIER },
              },
            ],
          },
        ],
      }),
    );
    expect(emitted.dynamicModules.length).toBeGreaterThan(0);
    expect(emitted.dynamicModules[0]!.hash).toBe(emitted.ecosystem!.hash);
    const dynamic = new TextDecoder().decode(emitted.dynamicModules[0]!.bytes);
    expect(dynamic).not.toMatch(/\b(?:from\s*|import\s*\()\s*["']@solidjs\/router["']/u);
    expect(emitted.authoredImportTables[0]!.entries[0]!.target).toMatchObject({
      kind: "module",
      ref: { hash: emitted.dynamicModules[0]!.hash },
    });
  }, 120_000);
});

describe("source-only emit", () => {
  it("emits the same cold module from a content-verified prebuilt library", async () => {
    const { emitSourceOnlyRevision } = await import("../src/source-only");
    const project = await projectOf([
      {
        path: "src/App.tsx",
        source: "export default function App() { return <main>Hello</main>; }\n",
      },
    ]);
    const revision = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "source-only",
      preferredModule: "src/App.tsx",
    });
    const library = await frozenClientLibraryFixture();
    const full = await emitRevision(revision);
    const sourceOnly = await emitSourceOnlyRevision({
      installedGraphIdentity: `b3:${"0".repeat(32)}`,
      revision,
      library,
    });
    expect(sourceOnly.library.hash).toBe(library.hash);
    expect(sourceOnly.cold.hash).toBe(full.cold.hash);
    expect(new TextDecoder().decode(sourceOnly.cold.bytes)).toContain("Hello");
  }, 60_000);

  it("refuses a prebuilt library whose claimed hash does not match its bytes", async () => {
    const { emitSourceOnlyRevision } = await import("../src/source-only");
    const project = await projectOf([
      {
        path: "src/App.tsx",
        source: "export default function App() { return <main>Hello</main>; }\n",
      },
    ]);
    const revision = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "source-only-forged",
      preferredModule: "src/App.tsx",
    });
    const library = await frozenClientLibraryFixture();
    await expect(
      emitSourceOnlyRevision({
        installedGraphIdentity: `b3:${"0".repeat(32)}`,
        revision,
        library: { ...library, hash: `b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` },
      }),
    ).rejects.toThrow(/does not match content/);
  }, 60_000);

  it("uses the verified ecosystem input for authored dynamic-import tables", async () => {
    const { emitSourceOnlyRevision, SourceOnlyFrozenInputError } =
      await import("../src/source-only");
    const library = await frozenClientLibraryFixture();
    const specifier = "@solidjs/router";
    const revision = inputOf([{ def: DEF, source: ulSrc("TaskList"), nfIdOf }], {
      foreignSpecifiers: ["solid-js", specifier],
      authoredImportTables: [
        {
          importerIdentity: "module:app/main.tsx",
          importer: "app/main.tsx",
          entries: [{ authoredSpecifier: specifier, target: { kind: "module", specifier } }],
        },
      ],
    });
    await expect(
      emitSourceOnlyRevision({ installedGraphIdentity: `b3:${"0".repeat(32)}`, revision, library }),
    ).rejects.toBeInstanceOf(SourceOnlyFrozenInputError);
    const emitted = await emitSourceOnlyRevision({
      installedGraphIdentity: `b3:${"0".repeat(32)}`,
      revision,
      library,
      ecosystem: { module: library, coveredSpecifiers: [specifier] },
    });
    expect(emitted.dynamicModules).toHaveLength(1);
    expect(emitted.dynamicModules[0]).toMatchObject({ url: library.url, hash: library.hash });
    expect(emitted.dynamicModules[0]!.bytes).toBe(library.bytes);
    expect(emitted.authoredImportTables[0]!.entries[0]!.target).toMatchObject({
      kind: "module",
      ref: { url: library.url, hash: library.hash },
    });
  }, 60_000);

  it("refuses a requested foreign specifier outside the prebuilt ecosystem roster", async () => {
    const { emitSourceOnlyRevision, SourceOnlyUnsupportedSpecifierError } =
      await import("../src/source-only");
    const library = await frozenClientLibraryFixture();
    const revision = inputOf([{ def: DEF, source: ulSrc("TaskList"), nfIdOf }], {
      foreignSpecifiers: ["solid-js", "@solidjs/meta"],
    });
    const refusal = await emitSourceOnlyRevision({
      installedGraphIdentity: `b3:${"0".repeat(32)}`,
      revision,
      library,
      ecosystem: { module: library, coveredSpecifiers: ["@solidjs/router"] },
    }).then(
      () => {
        throw new Error("unsupported authored specifier was accepted");
      },
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(SourceOnlyUnsupportedSpecifierError);
    expect(refusal).toMatchObject({ unsupportedSpecifiers: ["@solidjs/meta"] });
  }, 60_000);
});

const MANAGED_STRINGS: QueryContract<readonly [string], readonly string[]> = Object.freeze({
  versionId: queryVersionId("native-t3b.strings.v1"),
  arguments: Object.freeze({
    elements: Object.freeze([{ kind: "string" as const }]),
  }),
  result: Object.freeze({
    kind: "array" as const,
    element: Object.freeze({ kind: "string" as const }),
  }),
});

const MANAGED_QUERY_TARGET = Object.freeze({ queryId: "query-todos" });

function managedQueryHarness(owner: string, occurrence: string) {
  const host = createFakeQueryHost();
  const runtime = createQueryRuntime({ producer: host.producer });
  const resources = new ManagedResourceRegistry();
  const read = openManagedQueryRead<readonly string[]>({
    owner,
    occurrence,
    runtime,
    resources,
    target: MANAGED_QUERY_TARGET,
  });
  return { host, runtime, resources, read, scope: host.mintScope("t3b") as QueryScopeId };
}

function latestManagedRecord(harness: ReturnType<typeof managedQueryHarness>) {
  const record = harness.host.producer.records().at(-1);
  if (record === undefined) throw new Error("managed query producer has no record");
  return record;
}

function publishManagedSnapshot(
  harness: ReturnType<typeof managedQueryHarness>,
  value: readonly string[],
): void {
  const record = latestManagedRecord(harness);
  record.sink.publish({
    type: "snapshot",
    generation: record.request.generation,
    authority: "server-committed",
    completeness: "complete",
    value: Object.freeze(value),
  });
}

function publishManagedFailure(
  harness: ReturnType<typeof managedQueryHarness>,
  failure: QueryFailure,
): void {
  const record = latestManagedRecord(harness);
  record.sink.publish({
    type: "failure",
    generation: record.request.generation,
    failure,
  });
}

function publishManagedDisconnect(harness: ReturnType<typeof managedQueryHarness>): void {
  const record = latestManagedRecord(harness);
  record.sink.publish({
    type: "disconnect",
    generation: record.request.generation,
  });
}

function selectManagedStrings(harness: ReturnType<typeof managedQueryHarness>): void {
  expect(
    harness.read.occurrence.select({
      contract: MANAGED_STRINGS,
      arguments: Object.freeze(["todos"]),
      scope: harness.scope,
    }),
  ).toEqual({ ok: true });
}

const MANAGED_DISPOSE_DOORS = [
  {
    name: "read.dispose",
    run: (harness: ReturnType<typeof managedQueryHarness>) => harness.read.dispose(),
  },
  {
    name: "occurrence.dispose",
    run: (harness: ReturnType<typeof managedQueryHarness>) => harness.read.occurrence.dispose(),
  },
  {
    name: "releaseOwner",
    run: (harness: ReturnType<typeof managedQueryHarness>) => {
      expect(harness.resources.releaseOwner(harness.read.occurrence.identity.owner)).toEqual([]);
    },
  },
] as const;

function catchThenable<T>(
  read: () => T | Promise<T | undefined> | undefined,
): Promise<T | undefined> {
  try {
    const result = read();
    if (result instanceof Promise) return result;
  } catch (error) {
    if (error instanceof Promise) return error as Promise<T | undefined>;
    throw error;
  }
  throw new Error("expected a thenable");
}

function pendingOccurrence(
  options: {
    readonly notifyOnSubscribe?: boolean;
    readonly settleOnSubscribe?: "ready" | "failed";
  } = {},
) {
  let state: QueryState<readonly string[]> = Object.freeze({
    status: "pending",
    latest: undefined,
    error: undefined,
  });
  const listeners = new Set<QueryStateListener<readonly string[]>>();
  const notify = (next: QueryState<readonly string[]>): void => {
    state = next;
    for (const listener of [...listeners]) listener(state);
  };
  const occurrence = Object.assign(
    (): readonly string[] | undefined =>
      state.status === "ready" || state.status === "stale" ? state.value : undefined,
    {
      identity: Object.freeze({ owner: "TaskList@app", occurrence: "pending" }),
      select: () => ({ ok: true as const }),
      state: () => state,
      latest: () => state.latest,
      error: () => state.error,
      onStateChange: (listener: QueryStateListener<readonly string[]>) => {
        listeners.add(listener);
        if (options.settleOnSubscribe === "ready") {
          state = Object.freeze({
            status: "ready" as const,
            value: Object.freeze(["sync"]),
            latest: Object.freeze(["sync"]),
            error: undefined,
          });
          listener(state);
        } else if (options.settleOnSubscribe === "failed") {
          state = Object.freeze({
            status: "failed" as const,
            latest: undefined,
            error: MANAGED_OFFLINE_FAILURE,
          });
          listener(state);
        } else if (options.notifyOnSubscribe === true) {
          listener(state);
        }
        let subscribed = true;
        return () => {
          if (!subscribed) return;
          subscribed = false;
          listeners.delete(listener);
        };
      },
      refetch: () => false,
      captureSnapshotTarget: () => undefined,
      captureActiveSnapshot: () => undefined,
      dispose: () => undefined,
    },
  );
  return { occurrence, listeners, notify };
}

const MANAGED_OFFLINE_FAILURE: QueryFailure = Object.freeze({
  code: "OFFLINE",
  fault: "system",
  message: "offline",
  retryable: true,
});

function controllableManagedPort(
  occurrence: string,
  options: {
    readonly owner?: string;
    readonly notifyOnSubscribe?: boolean;
    readonly throwOnSubscribe?: unknown;
    readonly throwAfterFirstSubscribe?: unknown;
    readonly throwOnRegister?: unknown;
    readonly throwOnDispose?: unknown;
    readonly throwOnUnsubscribe?: unknown;
    readonly onSubscribe?: () => void;
  } = {},
) {
  const owner = options.owner ?? "TaskList@app";
  let state: QueryState<readonly string[]> = Object.freeze({
    status: "pending",
    latest: undefined,
    error: undefined,
  });
  const listeners = new Set<QueryStateListener<readonly string[]>>();
  let bindingDisposeCount = 0;
  let selectCount = 0;
  let refetchCount = 0;
  let subscriptionCount = 0;
  const identity = Object.freeze({ owner, occurrence });
  const notify = (next: QueryState<readonly string[]>): void => {
    state = next;
    for (const listener of [...listeners]) listener(state);
  };
  const binding: QueryBinding<readonly string[]> = {
    identity,
    select: () => {
      selectCount += 1;
      return { ok: true };
    },
    state: () => state,
    value: () => (state.status === "ready" || state.status === "stale" ? state.value : undefined),
    latest: () => state.latest,
    error: () => state.error,
    onStateChange: (listener) => {
      subscriptionCount += 1;
      listeners.add(listener);
      if (options.throwOnSubscribe !== undefined) throw options.throwOnSubscribe;
      if (options.throwAfterFirstSubscribe !== undefined && listeners.size > 1) {
        throw options.throwAfterFirstSubscribe;
      }
      if (options.notifyOnSubscribe === true) listener(state);
      options.onSubscribe?.();
      let subscribed = true;
      return () => {
        if (!subscribed) return;
        subscribed = false;
        if (options.throwOnUnsubscribe !== undefined) throw options.throwOnUnsubscribe;
        listeners.delete(listener);
      };
    },
    refetch: () => {
      refetchCount += 1;
      return true;
    },
    captureSnapshotTarget: () => undefined,
    captureActiveSnapshot: () => undefined,
    dispose: () => {
      bindingDisposeCount += 1;
      listeners.clear();
      if (options.throwOnDispose !== undefined) throw options.throwOnDispose;
    },
  };
  const registry = new ManagedResourceRegistry();
  const consumptions: Array<{ readonly owner: string; readonly token: number }> = [];
  const resources: QueryOccurrenceResourcePort = {
    register: (resourceOwner, kind, release) => {
      if (options.throwOnRegister !== undefined && registry.live().length > 0) {
        throw options.throwOnRegister;
      }
      return registry.register(resourceOwner, kind, release);
    },
    consume: (resourceOwner, token) => {
      consumptions.push({ owner: resourceOwner, token });
      registry.consume(resourceOwner, token);
    },
  };
  const runtime: QueryOccurrenceRuntimePort = {
    openBinding: <Opened = unknown>() =>
      Object.freeze({
        ok: true as const,
        binding: binding as unknown as QueryBinding<Opened>,
      }),
  };
  return {
    owner,
    runtime,
    resources,
    listeners,
    registry,
    consumptions,
    bindingDisposeCount: () => bindingDisposeCount,
    selectCount: () => selectCount,
    refetchCount: () => refetchCount,
    subscriptionCount: () => subscriptionCount,
    open: () =>
      openManagedQueryRead<readonly string[]>({
        owner,
        occurrence,
        runtime,
        resources,
        target: MANAGED_QUERY_TARGET,
      }),
    notifyPending: () => {
      notify(
        Object.freeze({
          status: "pending" as const,
          latest: undefined,
          error: undefined,
        }),
      );
    },
    notifyReady: (value: readonly string[]) => {
      notify(
        Object.freeze({
          status: "ready" as const,
          value,
          latest: value,
          error: undefined,
        }),
      );
    },
    notifyFailed: (error: QueryFailure) => {
      notify(
        Object.freeze({
          status: "failed" as const,
          latest: undefined,
          error,
        }),
      );
    },
  };
}

function nativeQueryUse(over: {
  readonly printedText: string;
  readonly snippet: string;
  readonly nth?: number;
  readonly queryUseSiteId?: string;
  readonly ownerSlot?: string;
  readonly bindingId?: NativeQueryUseSite["bindingId"];
  readonly invocation?: NativeQueryUseSite["invocation"];
  readonly queryId?: string;
  readonly queryVersion?: string;
  readonly role?: PrintedAuthoredUseRecord["role"];
}): NativeQueryUseSite {
  const start = nthIndex(over.printedText, over.snippet, over.nth ?? 0);
  const role = over.role ?? "call";
  const callee = role === "call" ? /^[A-Za-z_$][\w$]*/u.exec(over.snippet)?.[0] : undefined;
  const span = spanAt(over.printedText, start, callee?.length ?? over.snippet.length);
  const queryUseSiteId = over.queryUseSiteId ?? "use-todos";
  return {
    queryUseSiteId,
    ownerSlot: (over.ownerSlot ?? "app/main.tsx#App") as NativeQueryUseSite["ownerSlot"],
    bindingId: over.bindingId ?? "module:app/main.tsx#todos",
    invocation: over.invocation ?? "createMemo",
    queryId: over.queryId ?? "query-todos",
    queryVersion: over.queryVersion ?? "query-todos-v1",
    sourceServerReferenceId: "ref-load-todos",
    contract: Object.freeze({
      arguments: Object.freeze({ elements: Object.freeze([]) }),
      result: Object.freeze({ kind: "array", element: Object.freeze({ kind: "string" }) }),
    }),
    sourceUse: {
      path: "app/main.tsx",
      start,
      end: start + over.snippet.length,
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

function controllableManagedRead(
  occurrence: string,
  options: {
    readonly owner?: string;
  } = {},
) {
  const port = controllableManagedPort(occurrence, options);
  return { ...port, read: port.open() };
}

function nativeQueryCensus(
  over: {
    readonly uses?: NativeRouterQueryCensusInput["uses"];
    readonly exportName?: string;
    readonly modulePath?: string;
    readonly queryId?: string;
    readonly queryVersion?: string;
  } = {},
): NativeRouterQueryCensusInput {
  const queryId = over.queryId ?? "query-todos";
  const queryVersion = over.queryVersion ?? "query-todos-v1";
  const modulePath = over.modulePath ?? "app/main.tsx";
  const exportName = over.exportName ?? "todos";
  const bindings = new Map<string, NativeRouterQueryCensusInput["bindings"][number]>([
    [
      managedQueryModuleBindingId(`${modulePath}#${exportName}`),
      {
        bindingId: managedQueryModuleBindingId(`${modulePath}#${exportName}`),
        queryId,
        references: Object.freeze([]),
      },
    ],
  ]);
  for (const use of over.uses ?? []) {
    const existing = bindings.get(use.bindingId);
    bindings.set(use.bindingId, {
      bindingId: use.bindingId,
      queryId: use.queryId,
      references: Object.freeze([...(existing?.references ?? []), use.queryUseSiteId]),
    });
  }
  return {
    sources: Object.freeze([
      {
        serverReferenceId: "ref-load-todos",
        modulePath,
        exportName: "loadTodos",
      },
    ]),
    queries: Object.freeze([
      {
        queryId,
        queryVersion,
        declarationId: "decl-todos",
        sourceServerReferenceId: "ref-load-todos",
        routerKey: "todos",
        modulePath,
        exportName,
      },
    ]),
    uses: Object.freeze(over.uses ?? []),
    bindings: Object.freeze([...bindings.values()]),
  };
}

function nativeQueryDataOperations(
  over: {
    readonly ownerId?: string;
    readonly reads?: readonly Readonly<{
      queryUseSiteId: string;
      ownerId: string;
    }>[];
    readonly settlement?: "route-preload" | "active-key" | "ordinary-revalidation";
  } = {},
): AdmittedNativeSolidDataOperationsArtifact {
  const readOwners =
    over.reads ??
    Object.freeze([
      Object.freeze({
        queryUseSiteId: "use-todos",
        ownerId: over.ownerId ?? "app/main.tsx#App",
      }),
    ]);
  const serverReferences = Object.freeze([
    Object.freeze({
      serverReferenceId: "ref-load-todos",
      transport: "query" as const,
      callableId: "callable-load-todos",
      declarationId: "decl-load-todos",
      callableVersion: "callable-load-todos-v1",
      modulePath: "app/main.tsx",
      exportName: "loadTodos",
    }),
  ]);
  const queries = Object.freeze([
    Object.freeze({
      queryId: "query-todos",
      queryVersion: "query-todos-v1",
      declarationId: "decl-todos",
      sourceServerReferenceId: "ref-load-todos",
      routerKey: "todos",
      modulePath: "app/main.tsx",
      exportName: "todos",
    }),
  ]);
  const exports = Object.freeze([
    ...serverReferences.flatMap((row) =>
      (["client", "server"] as const).map((side) =>
        Object.freeze({
          modulePath: row.modulePath,
          exportName: row.exportName,
          side,
          projectionId: row.serverReferenceId,
        }),
      ),
    ),
    ...queries.flatMap((row) =>
      (["client", "server"] as const).map((side) =>
        Object.freeze({
          modulePath: row.modulePath,
          exportName: row.exportName,
          side,
          projectionId: row.queryId,
        }),
      ),
    ),
  ]);
  return admitNativeSolidDataOperationsArtifact({
    revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
    serverReferences,
    queries,
    actions: Object.freeze([]),
    router: Object.freeze({
      rootRouteId: SYNTHETIC_NATIVE_ROOT_ROUTE_ID,
      routes: Object.freeze([
        Object.freeze({
          routeId: SYNTHETIC_NATIVE_ROOT_ROUTE_ID,
          pathContract: NATIVE_GENERATED_ROOT_PATH_V1,
          children: Object.freeze([]),
          preloadQueryUseSiteIds: Object.freeze(
            (over.settlement ?? "active-key") === "route-preload"
              ? readOwners.map((read) => read.queryUseSiteId)
              : [],
          ),
        }),
      ]),
    }),
    routes: Object.freeze([
      Object.freeze({
        routeId: SYNTHETIC_NATIVE_ROOT_ROUTE_ID,
        pathContract: NATIVE_GENERATED_ROOT_PATH_V1,
      }),
    ]),
    reads: Object.freeze(
      readOwners.map((read) =>
        Object.freeze({
          queryUseSiteId: read.queryUseSiteId,
          ownerId: read.ownerId,
          occurrence: "todos",
          queryId: "query-todos",
          queryVersion: "query-todos-v1",
          ownerRouteIds: Object.freeze([SYNTHETIC_NATIVE_ROOT_ROUTE_ID]),
          arguments: Object.freeze([]),
          settlement: over.settlement ?? "active-key",
        }),
      ),
    ),
    activeView: Object.freeze(
      readOwners.map((read) =>
        Object.freeze({
          leafRouteId: SYNTHETIC_NATIVE_ROOT_ROUTE_ID,
          queryUseSiteId: read.queryUseSiteId,
        }),
      ),
    ),
    exports,
  });
}

const SYNTHETIC_NATIVE_ROOT_ROUTE_ID = `route:${encodeURIComponent(
  JSON.stringify(["v2", null, NATIVE_GENERATED_ROOT_PATH_V1, null, [], null]),
)}`;

function nativeQueryRouterTree(): NativeRouterTreeProjectionInput {
  const roster = Object.freeze([
    Object.freeze({
      queryUseSiteId: "use-todos",
      queryId: "query-todos",
      queryVersion: "query-todos-v1",
      ownerRouteIds: Object.freeze([SYNTHETIC_NATIVE_ROOT_ROUTE_ID]),
      arguments: Object.freeze([]),
      settlement: "active-key" as const,
    }),
  ]);
  return Object.freeze({
    emission: Object.freeze({
      syntheticRoot: true,
      owner: nativeGeneratedRootOwnerV1("app/main.tsx#App"),
      queryReferences: Object.freeze([
        Object.freeze({
          querySiteId: "decl-todos",
          queryId: "query-todos",
          queryVersion: "query-todos-v1",
          sourceServerReferenceId: "ref-load-todos",
          modulePath: "app/main.tsx",
          exportName: "todos",
          routerKey: "todos",
          contract: Object.freeze({
            arguments: Object.freeze({ elements: Object.freeze([]) }),
            result: Object.freeze({
              kind: "array" as const,
              element: Object.freeze({ kind: "string" as const }),
            }),
          }),
        }),
      ]),
      authoredRouteSourceSlots: Object.freeze([]),
      authoredPreloadOwnerSlots: Object.freeze([]),
      preloadCalls: Object.freeze([]),
      components: Object.freeze([]),
    }),
    routes: Object.freeze([
      Object.freeze({
        routeId: SYNTHETIC_NATIVE_ROOT_ROUTE_ID,
        pathContract: NATIVE_GENERATED_ROOT_PATH_V1,
      }),
    ]),
    reads: Object.freeze([
      Object.freeze({
        queryUseSiteId: "use-todos",
        ownerId: "app/main.tsx#App",
        occurrence: "todos",
        queryId: "query-todos",
        queryVersion: "query-todos-v1",
        ownerRouteIds: Object.freeze([SYNTHETIC_NATIVE_ROOT_ROUTE_ID]),
        arguments: Object.freeze([]),
        settlement: "active-key" as const,
      }),
    ]),
    activeView: Object.freeze([
      Object.freeze({
        leafRouteId: SYNTHETIC_NATIVE_ROOT_ROUTE_ID,
        queryUseSiteId: "use-todos",
      }),
    ]),
    serverPreloadRoster: roster,
    clientQueryRoster: roster,
  });
}

function routerQueryApp(
  body: string,
  options: { readonly serverSource?: boolean } = {},
): { readonly path: string; readonly source: string } {
  return {
    path: "app/main.tsx",
    source: [
      'import { query } from "@solidjs/router";',
      'import { createMemo } from "solid-js";',
      options.serverSource === true
        ? 'async function loadTodos() { "use server"; return ["live"]; }'
        : 'function loadTodos() { return ["live"]; }',
      'export const todos = query(loadTodos, "todos");',
      "export function App() {",
      body,
      "}",
      "",
    ].join("\n"),
  };
}

describe("managed QueryRuntime query reads", () => {
  it("attaches only the exact owner's reads during addressed compilation", () => {
    const uses = [
      nativeQueryUse({
        printedText: "todos()",
        snippet: "todos()",
        queryUseSiteId: "use-main",
        ownerSlot: "app/main.tsx#App",
      }),
      nativeQueryUse({
        printedText: "todos()",
        snippet: "todos()",
        queryUseSiteId: "use-right",
        ownerSlot: "app/right.tsx#Panel",
      }),
    ];
    const census = nativeQueryCensus({ uses });
    const plans = planManagedQueryReads(census).plans;
    const artifact = nativeQueryDataOperations({
      reads: Object.freeze(
        uses.map((use) =>
          Object.freeze({
            queryUseSiteId: use.queryUseSiteId,
            ownerId: use.ownerSlot,
          }),
        ),
      ),
    });

    expect(
      deriveNativeActiveKeyDelivery({
        artifact,
        managedQueryReads: plans.filter((plan) => plan.ownerSlot.startsWith("app/right.tsx#")),
        censusQueries: census.queries,
        ownerPath: "app/right.tsx",
      }).reads.map((read) => read.queryUseSiteId),
    ).toEqual(["use-right"]);
    expect(() =>
      deriveNativeActiveKeyDelivery({
        artifact,
        managedQueryReads: plans.filter((plan) => plan.ownerSlot.startsWith("app/main.tsx#")),
        censusQueries: census.queries,
        ownerPath: "app/right.tsx",
      }),
    ).toThrow(expect.objectContaining({ code: "KST_DATA_OPERATION_ARTIFACT_INVALID" }));
    expect(() =>
      deriveNativeActiveKeyDelivery({
        artifact,
        managedQueryReads: plans.filter((plan) => plan.ownerSlot.startsWith("app/right.tsx#")),
        censusQueries: census.queries,
      }),
    ).toThrow(expect.objectContaining({ code: "KST_DATA_OPERATION_ARTIFACT_INVALID" }));
  });

  const deepFreeze = <T>(value: T): T => {
    if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
      for (const child of Object.values(value)) deepFreeze(child);
      Object.freeze(value);
    }
    return value;
  };
  // The carrier key keeps the data rows of its last call (`keepDataRows`). The artifact fixes only
  // each read's site, query and owner; a census that moves a read keeps the artifact but changes
  // the read plans, so the kept rows answer only for the same census object.
  it("kept claim partition data rows answer only for the same census and artifact", async () => {
    const files = [
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;", {
        serverSource: true,
      }),
    ];
    const project = await projectOf(files, { belowAdmissionWithoutCanonicalRoster: true });
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const artifact = nativeQueryDataOperations();
    const current = (printedText: string) => ({
      project,
      verificationProject: project,
      compilationFacts: {
        revision: 1 as const,
        entry: "app/main.tsx#App" as SlotId,
        resolvedProjectSpecifiers: [],
      },
      projectId: "todo",
      routing: undefined,
      nativeRouterQueries: deepFreeze(
        nativeQueryCensus({ uses: [nativeQueryUse({ printedText, snippet: "todos()" })] }),
      ),
      nativeRouterTree: nativeQueryRouterTree(),
      nativeSolidDataOperations: artifact,
    });
    const before = current(printed);
    const moved = current(`\n\n${printed}`);
    const plansOf = (input: ReturnType<typeof current>, keep: boolean) =>
      claimPartitionNativeInputsV1(input, "app/main.tsx", keep).queryReadPlans;

    const kept = plansOf(before, true);
    expect(plansOf(before, true)).toBe(kept);
    expect(plansOf(moved, true)).toEqual(plansOf(moved, false));
    expect(plansOf(moved, false)).not.toEqual(kept);
  });

  it("derives and emits the active-key delivery roster only from the admitted T4D artifact", async () => {
    const files = [
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;", {
        serverSource: true,
      }),
    ];
    const project = await projectOf(files, { belowAdmissionWithoutCanonicalRoster: true });
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const artifact = nativeQueryDataOperations();
    const { input, out, code } = await emitProject(files, "todo", {
      nativeRouterQueries: nativeQueryCensus({
        uses: [nativeQueryUse({ printedText: printed, snippet: "todos()" })],
      }),
      nativeRouterTree: nativeQueryRouterTree(),
      nativeSolidDataOperations: artifact,
      belowAdmissionSiteFacts: [
        {
          def: "app/main.tsx#App",
          marker: "<div",
          siteId: "s1",
          head: { kind: "intrinsic", tag: "div" },
        },
      ],
    });

    expect(input.nativeActiveKeyDelivery).toEqual({
      revision: 1,
      reads: [
        {
          queryUseSiteId: "use-todos",
          queryId: "query-todos",
          queryVersion: "query-todos-v1",
          ownerRouteIds: [SYNTHETIC_NATIVE_ROOT_ROUTE_ID],
          settlement: "active-key",
          activeLeafRouteIds: [SYNTHETIC_NATIVE_ROOT_ROUTE_ID],
        },
      ],
    });
    expect(input.managedQueryReads?.[0]?.delivery).toEqual({
      settlement: "active-key",
      activeLeafRouteIds: [SYNTHETIC_NATIVE_ROOT_ROUTE_ID],
    });
    expect(out.nativeActiveKeyDeliveryEmission).toBe(input.nativeActiveKeyDelivery);
    // The publication is source-derived only; the roster it installs with is per-release data.
    expect(input.nativeSingleFlightPublication).toEqual({
      revision: 2,
      routerSlot: "todo#native-router-root",
    });
    expect(nativeServerIdentitiesV1(nativeSolidDataOperationsOf(artifact)).routes).toEqual([
      {
        leafRouteId: SYNTHETIC_NATIVE_ROOT_ROUTE_ID,
        reads: [
          {
            queryUseSiteId: "use-todos",
            queryId: "query-todos",
            queryVersion: "query-todos-v1",
            settlement: "active-key",
          },
        ],
      },
    ]);
    expect(out.nativeSingleFlightPublicationEmission).toBe(input.nativeSingleFlightPublication);
    // The revision manifest carries the publication; the whole-root module does not export it.
    expect(exportedNames(code)).not.toContain("_$nativeSingleFlightPublication");
    expect(code).toContain(
      `"delivery":{"settlement":"active-key","activeLeafRouteIds":[${JSON.stringify(SYNTHETIC_NATIVE_ROOT_ROUTE_ID)}]}`,
    );
  }, 60_000);

  it("refuses forged or compiler-disagreeing active-key artifacts", async () => {
    const files = [
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;"),
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const census = nativeQueryCensus({
      uses: [nativeQueryUse({ printedText: printed, snippet: "todos()" })],
    });
    const admitted = nativeQueryDataOperations();

    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        nativeRouterQueries: census,
        nativeSolidDataOperations: { ...admitted } as AdmittedNativeSolidDataOperationsArtifact,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        params: { reason: "roster-disagreement", at: "admitted-artifact" },
      }),
    );
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        nativeRouterQueries: census,
        nativeSolidDataOperations: nativeQueryDataOperations({ ownerId: "app/main.tsx#Other" }),
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        params: { reason: "roster-disagreement", at: "active-key:use-todos" },
      }),
    );
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        nativeRouterQueries: {
          ...census,
          sources: census.sources.map((row) => ({ ...row, serverReferenceId: "ref-other" })),
          queries: census.queries.map((row) => ({
            ...row,
            sourceServerReferenceId: "ref-other",
          })),
          uses: census.uses.map((row) => ({
            ...row,
            sourceServerReferenceId: "ref-other",
          })),
        },
        nativeSolidDataOperations: admitted,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        params: { reason: "roster-disagreement", at: "active-key:use-todos" },
      }),
    );
  });

  it("coded-refuses proxy and accessor census material without invoking traps", () => {
    let trapCalls = 0;
    const proxy = new Proxy([], {
      get() {
        trapCalls += 1;
        throw new Error("hostile-get");
      },
    });
    expect(() =>
      planManagedQueryReads({
        queries: proxy,
        sources: [],
        bindings: [],
        uses: [],
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_QUERY_CAPABILITY_INVALID",
        fault: "system",
        params: { reason: "malformed-admission" },
        repair: {
          id: "report-system-fault",
          params: { reason: "malformed-admission" },
        },
      }),
    );
    expect(trapCalls).toBe(0);

    let projectTrapCalls = 0;
    const hostileProject = new Proxy(
      {},
      {
        get() {
          projectTrapCalls += 1;
          throw new Error("hostile-project-traversal");
        },
      },
    );
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project: hostileProject as never,
        projectId: "hostile-census",
        nativeRouterQueries: {
          queries: proxy,
          sources: [],
          bindings: [],
          uses: [],
        },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_QUERY_CAPABILITY_INVALID",
        fault: "system",
        params: { reason: "malformed-admission" },
      }),
    );
    expect(trapCalls).toBe(0);
    expect(projectTrapCalls).toBe(0);

    const use = nativeQueryUse({ printedText: "const rows = todos();", snippet: "todos()" });
    const census = nativeQueryCensus({ uses: [use] });
    const accessor = { ...census.queries[0]! };
    Object.defineProperty(accessor, "queryVersion", {
      enumerable: true,
      get() {
        trapCalls += 1;
        throw new Error("hostile-accessor");
      },
    });
    expect(() => planManagedQueryReads({ ...census, queries: [accessor] })).toThrow(
      expect.objectContaining({
        code: "KST_QUERY_CAPABILITY_INVALID",
        params: { reason: "malformed-admission" },
      }),
    );
    expect(trapCalls).toBe(0);
  });

  it("owns and deeply freezes the admitted census snapshot", () => {
    const use = nativeQueryUse({ printedText: "const rows = todos();", snippet: "todos()" });
    const query = { ...nativeQueryCensus({ uses: [use] }).queries[0]! };
    const input = {
      ...nativeQueryCensus({
        uses: [
          {
            ...use,
            contract: {
              arguments: { elements: [] },
              result: { kind: "array", element: { kind: "string" } },
            },
          },
        ],
      }),
      queries: [query],
    };
    const admitted = planManagedQueryReads(input).census;
    query.queryVersion = "mutated-after-admission";

    expect(admitted.queries[0]!.queryVersion).toBe("query-todos-v1");
    expect(Object.isFrozen(admitted)).toBe(true);
    expect(Object.isFrozen(admitted.queries)).toBe(true);
    expect(Object.isFrozen(admitted.uses[0]!.contract)).toBe(true);
    expect(Object.isFrozen(admitted.uses[0]!.contract.result)).toBe(true);
    expect(Object.isFrozen(admitted.uses[0]!.sourceUse)).toBe(true);
    expect(Object.isFrozen(admitted.uses[0]!.printed)).toBe(true);
  });

  it("installs one private capability, selects exact authored args, and disposes with the store", () => {
    const opened: Array<{ arguments: readonly unknown[]; generation: number }> = [];
    const disposed: number[] = [];
    const store = installClientExecution(undefined, {
      identities: createServerIdentityCell({
        revision: 2,
        callables: [{ callableKey: "key:query-todos", serverReferenceId: "ref-query-todos" }],
        actions: [],
        queries: [
          {
            queryId: "query-todos",
            queryVersion: "query-todos-v1",
            sourceServerReferenceId: "ref-query-todos",
            routerKey: "query-todos",
            declarationId: "query-todos-site",
          },
        ],
        routes: [],
        optimisticMappings: [],
      }),
      facet: {
        open: (request, sink) => {
          opened.push({ arguments: request.arguments, generation: request.generation });
          sink.publish({
            type: "snapshot",
            generation: request.generation,
            authority: "server-committed",
            completeness: "complete",
            value: [request.arguments.join(":")],
          });
          return { dispose: () => disposed.push(request.generation) };
        },
      },
    });
    expect(store).not.toHaveProperty("queryRuntime");
    expect(store).not.toHaveProperty("queryResources");
    const target = { queryId: "query-todos" } as const;
    const [open] = managedQueryReadBinderFor(store)([
      {
        admission: {
          ...target,
          arguments: { elements: [{ kind: "string" }, { kind: "number" }] },
          result: { kind: "array", element: { kind: "string" } },
        },
        options: { owner: "app/main.tsx#App", occurrence: "use-todos", target },
      },
    ]);
    let read!: ManagedQueryRead<readonly string[]>;
    createRoot(() => {
      read = open!() as ManagedQueryRead<readonly string[]>;
    });
    expect(read("owner", 7)).toEqual(["owner:7"]);
    expect(opened).toEqual([{ arguments: ["owner", 7], generation: 1 }]);
    store.dispose();
    expect(disposed).toEqual([1]);
  });

  it("separates simultaneous mounted owners and disposes the shared producer structurally", () => {
    const opened: unknown[][] = [];
    let producerDisposals = 0;
    const store = installClientExecution(undefined, {
      identities: createServerIdentityCell({
        revision: 2,
        callables: [{ callableKey: "key:query-shared", serverReferenceId: "ref-query-shared" }],
        actions: [],
        queries: [
          {
            queryId: "query-shared",
            queryVersion: "query-shared-v1",
            sourceServerReferenceId: "ref-query-shared",
            routerKey: "query-shared",
            declarationId: "query-shared-site",
          },
        ],
        routes: [],
        optimisticMappings: [],
      }),
      facet: {
        open: (request, sink) => {
          opened.push([...request.arguments]);
          sink.publish({
            type: "snapshot",
            generation: request.generation,
            authority: "server-committed",
            completeness: "complete",
            value: ["ready"],
          });
          return {
            dispose: () => {
              producerDisposals += 1;
            },
          };
        },
      },
    });
    const target = { queryId: "query-shared" } as const;
    // One bound opener, as one emitted use site; each mounted instance opens it under its own owner.
    const [open] = managedQueryReadBinderFor(store)([
      {
        admission: {
          ...target,
          arguments: { elements: [{ kind: "string" }] },
          result: { kind: "array", element: { kind: "string" } },
        },
        options: { owner: "app/main.tsx#Repeated", occurrence: "same-static-use", target },
      },
    ]);
    let first!: ManagedQueryRead<readonly string[]>;
    let second!: ManagedQueryRead<readonly string[]>;
    let disposeFirst = (): void => undefined;
    let disposeSecond = (): void => undefined;
    createRoot((dispose) => {
      disposeFirst = dispose;
      first = open!() as ManagedQueryRead<readonly string[]>;
      expect(first("same-args")).toEqual(["ready"]);
    });
    createRoot((dispose) => {
      disposeSecond = dispose;
      second = open!() as ManagedQueryRead<readonly string[]>;
      expect(second("same-args")).toEqual(["ready"]);
    });
    expect(first.occurrence.identity.occurrence).toBe("same-static-use");
    expect(second.occurrence.identity.occurrence).toBe("same-static-use");
    expect(first.occurrence.identity.owner).not.toBe(second.occurrence.identity.owner);
    expect(opened).toEqual([["same-args"]]);
    disposeFirst();
    expect(producerDisposals).toBe(0);
    expect(second("same-args")).toEqual(["ready"]);
    disposeSecond();
    expect(producerDisposals).toBe(1);
    store.dispose();
    expect(producerDisposals).toBe(1);
  });

  it("binds a managed query batch atomically and retires exact-plan openers", () => {
    const store = installClientExecution(undefined, {
      facet: { open: () => ({ dispose: () => undefined }) },
    });
    const binder = managedQueryReadBinderFor(store);
    // Two uses of one query must agree on its admitted contract.
    const plan = (result: "string" | "number") => ({
      admission: {
        queryId: "query-atomic",
        arguments: { elements: [] },
        result: { kind: result },
      },
      options: {
        owner: "app/main.tsx#App",
        occurrence: `use-${result}`,
        target: { queryId: "query-atomic" },
      },
    });
    expect(() => binder([plan("string"), plan("number")])).toThrow(
      expect.objectContaining({
        code: "KST_QUERY_CAPABILITY_INVALID",
        params: expect.objectContaining({ reason: "malformed-admission" }),
      }),
    );

    const [open] = binder([plan("string")]);
    expect(open).toBeTypeOf("function");
    expect(() => open!()).toThrow(
      expect.objectContaining({
        code: "KST_QUERY_CAPABILITY_INVALID",
        params: expect.objectContaining({ reason: "outside-solid-owner" }),
      }),
    );
    store.dispose();
    createRoot(() => {
      expect(() => open!()).toThrow(
        expect.objectContaining({
          code: "KST_QUERY_CAPABILITY_INVALID",
          params: expect.objectContaining({ reason: "missing-capability" }),
        }),
      );
    });
  });

  it("suspends before the first checked snapshot and never reads Router cache", async () => {
    const routerCache = Object.freeze({ todos: Object.freeze(["cached"]) });
    const harness = managedQueryHarness("TaskList@app", "suspend-todos");
    expect(
      harness.read.occurrence.select({
        contract: MANAGED_STRINGS,
        arguments: Object.freeze(["todos"]),
        scope: harness.scope,
      }),
    ).toEqual({ ok: true });

    const pending = harness.read();
    expect(pending).toBeInstanceOf(Promise);
    expect(routerCache.todos).toEqual(["cached"]);

    publishManagedSnapshot(harness, ["ready"]);
    await expect(pending as Promise<readonly string[]>).resolves.toEqual(["ready"]);
    expect(harness.read()).toEqual(["ready"]);
  });

  it("throws the checked QueryRuntime error instead of returning undefined", () => {
    const harness = managedQueryHarness("TaskList@app", "failed-todos");
    expect(
      harness.read.occurrence.select({
        contract: MANAGED_STRINGS,
        arguments: Object.freeze(["todos"]),
        scope: harness.scope,
      }),
    ).toEqual({ ok: true });
    const record = harness.host.producer.records().at(-1)!;
    const failure = Object.freeze({
      code: "OFFLINE",
      fault: "system" as const,
      message: "offline",
      retryable: true,
    });
    record.sink.publish({
      type: "failure",
      generation: record.request.generation,
      failure,
    });
    expect(harness.read.occurrence.state().status).toBe("failed");
    try {
      void harness.read();
      throw new Error("failed managed read must throw");
    } catch (error) {
      expect(error).toMatchObject(failure);
    }
  });

  it("accepted snapshots are reactive without Router cache", () => {
    const routerCache = Object.freeze({ todos: Object.freeze(["cached"]) });
    const harness = managedQueryHarness("TaskList@app", "reactive-todos");
    const seen: Array<readonly string[] | undefined> = [];
    const unsubscribe = harness.read.occurrence.onStateChange(() => {
      const value = harness.read();
      if (value instanceof Promise) throw new Error("a checked snapshot read returned a Promise");
      seen.push(value);
    });
    expect(harness.read()).toBeInstanceOf(Promise);
    expect(
      harness.read.occurrence.select({
        contract: MANAGED_STRINGS,
        arguments: Object.freeze(["todos"]),
        scope: harness.scope,
      }),
    ).toEqual({ ok: true });
    publishManagedSnapshot(harness, ["live"]);
    unsubscribe();
    expect(seen.at(-1)).toEqual(["live"]);
    expect(harness.read()).toEqual(["live"]);
    expect(harness.read()).not.toBe(routerCache.todos);
  });

  it("binds distinct owner/occurrence identities for multiple managed reads", () => {
    const host = createFakeQueryHost();
    const runtime = createQueryRuntime({ producer: host.producer });
    const resources = new ManagedResourceRegistry();
    const first = createManagedQueryRead({
      owner: "Panel@app",
      occurrence: "createMemo:app/main.tsx:1:10",
      runtime,
      resources,
    });
    const second = createManagedQueryRead({
      owner: "Panel@app",
      occurrence: "createMemo:app/main.tsx:1:40",
      runtime,
      resources,
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) throw new Error("both reads must open");
    expect(first.read.occurrence.identity).toEqual({
      owner: "Panel@app",
      occurrence: "createMemo:app/main.tsx:1:10",
    });
    expect(second.read.occurrence.identity).toEqual({
      owner: "Panel@app",
      occurrence: "createMemo:app/main.tsx:1:40",
    });
    expect(first.read.occurrence.identity).not.toEqual(second.read.occurrence.identity);
    expect(first.read.target).toBeUndefined();
    expect(second.read.target).toBeUndefined();
  });

  it("accepts a synchronous onStateChange callback without throwing", async () => {
    const pendingNotify = pendingOccurrence({ notifyOnSubscribe: true });
    const pendingThen = catchThenable(() => readManagedQuery(pendingNotify.occurrence));
    expect(pendingThen).toBeInstanceOf(Promise);
    expect(pendingNotify.listeners.size).toBe(1);
    expect(catchThenable(() => readManagedQuery(pendingNotify.occurrence))).toBe(pendingThen);

    const syncReady = pendingOccurrence({ settleOnSubscribe: "ready" });
    const readyThen = catchThenable(() => readManagedQuery(syncReady.occurrence));
    await expect(readyThen).resolves.toEqual(["sync"]);
    expect(syncReady.listeners.size).toBe(0);
    expect(readManagedQuery(syncReady.occurrence)).toEqual(["sync"]);

    const syncFailed = pendingOccurrence({ settleOnSubscribe: "failed" });
    const failedThen = catchThenable(() => readManagedQuery(syncFailed.occurrence));
    await expect(failedThen).rejects.toBe(MANAGED_OFFLINE_FAILURE);
    expect(syncFailed.listeners.size).toBe(0);
    try {
      void readManagedQuery(syncFailed.occurrence);
      throw new Error("failed managed read must throw");
    } catch (error) {
      expect(error).toBe(MANAGED_OFFLINE_FAILURE);
    }
  });

  it("returns the same pending Promise for repeated suspend reads", () => {
    const harness = managedQueryHarness("TaskList@app", "thenable-identity");
    selectManagedStrings(harness);
    const first = catchThenable(harness.read);
    const second = catchThenable(harness.read);
    expect(first).toBe(second);
    expect(catchThenable(() => readManagedQuery(harness.read.occurrence))).toBe(first);
    harness.read.dispose();
  });

  it("clears the pending Promise cache once the occurrence settles", async () => {
    const fake = controllableManagedRead("settle-cache");
    const first = catchThenable(fake.read);
    fake.notifyReady(["ready"]);
    await expect(first).resolves.toEqual(["ready"]);
    expect(fake.listeners.size).toBe(1);
    fake.notifyPending();
    const second = catchThenable(fake.read);
    expect(second).not.toBe(first);
    expect(second).toBe(catchThenable(fake.read));
  });

  it("rejects the pending thenable with the exact checked failure", async () => {
    const harness = managedQueryHarness("TaskList@app", "failed-thenable");
    selectManagedStrings(harness);
    const thenable = catchThenable(harness.read);
    publishManagedFailure(harness, MANAGED_OFFLINE_FAILURE);
    let rejected: unknown;
    try {
      await thenable;
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toMatchObject(MANAGED_OFFLINE_FAILURE);
    try {
      void harness.read();
      throw new Error("failed managed read must throw");
    } catch (error) {
      expect(error).toBe(rejected);
    }
    harness.read.dispose();
    try {
      void harness.read();
      throw new Error("failed managed read must throw after dispose");
    } catch (error) {
      expect(error).toBe(rejected);
    }
  });

  it("disposes bump and pending subscriptions exactly once", () => {
    const explicit = controllableManagedRead("dispose-once");
    void catchThenable(explicit.read);
    expect(explicit.registry.live()).toHaveLength(2);
    expect(explicit.listeners.size).toBe(2);
    explicit.read.dispose();
    expect(explicit.registry.live()).toEqual([]);
    expect(explicit.listeners.size).toBe(0);
    expect(explicit.bindingDisposeCount()).toBe(1);
    expect(explicit.consumptions).toHaveLength(2);
    explicit.read.dispose();
    expect(explicit.bindingDisposeCount()).toBe(1);
    expect(explicit.consumptions).toHaveLength(2);
    explicit.registry.releaseOwner(explicit.owner);
    expect(explicit.bindingDisposeCount()).toBe(1);

    const structural = controllableManagedRead("structural-dispose");
    void catchThenable(structural.read);
    expect(structural.registry.releaseOwner(structural.owner)).toEqual([]);
    expect(structural.listeners.size).toBe(0);
    expect(structural.bindingDisposeCount()).toBe(1);
    expect(structural.consumptions).toHaveLength(1);
    structural.read.dispose();
    expect(structural.bindingDisposeCount()).toBe(1);
    expect(structural.consumptions).toHaveLength(1);

    const viaOccurrence = controllableManagedRead("dispose-occurrence");
    void catchThenable(viaOccurrence.read);
    expect(viaOccurrence.read.dispose).toBe(viaOccurrence.read.occurrence.dispose);
    viaOccurrence.read.occurrence.dispose();
    expect(viaOccurrence.registry.live()).toEqual([]);
    expect(viaOccurrence.listeners.size).toBe(0);
    expect(viaOccurrence.bindingDisposeCount()).toBe(1);
    expect(viaOccurrence.consumptions).toHaveLength(2);
    viaOccurrence.read.dispose();
    viaOccurrence.registry.releaseOwner(viaOccurrence.owner);
    expect(viaOccurrence.bindingDisposeCount()).toBe(1);
    expect(viaOccurrence.consumptions).toHaveLength(2);
  });

  it("does not cross-contaminate concurrent occurrence thenables", async () => {
    const host = createFakeQueryHost();
    const runtime = createQueryRuntime({ producer: host.producer });
    const resources = new ManagedResourceRegistry();
    const firstScope = host.mintScope("t3b-first") as QueryScopeId;
    const secondScope = host.mintScope("t3b-second") as QueryScopeId;
    const first = openManagedQueryRead<readonly string[]>({
      owner: "Panel@app",
      occurrence: "first",
      runtime,
      resources,
      target: MANAGED_QUERY_TARGET,
    });
    const second = openManagedQueryRead<readonly string[]>({
      owner: "Panel@app",
      occurrence: "second",
      runtime,
      resources,
      target: MANAGED_QUERY_TARGET,
    });
    expect(
      first.occurrence.select({
        contract: MANAGED_STRINGS,
        arguments: Object.freeze(["todos"]),
        scope: firstScope,
      }),
    ).toEqual({ ok: true });
    expect(
      second.occurrence.select({
        contract: MANAGED_STRINGS,
        arguments: Object.freeze(["todos"]),
        scope: secondScope,
      }),
    ).toEqual({ ok: true });
    const firstThen = catchThenable(first);
    const secondThen = catchThenable(second);
    expect(firstThen).not.toBe(secondThen);
    const firstRecord = host.producer.records()[0]!;
    firstRecord.sink.publish({
      type: "snapshot",
      generation: firstRecord.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: Object.freeze(["a"]),
    });
    await expect(firstThen).resolves.toEqual(["a"]);
    expect(second.occurrence.state().status).toBe("pending");
    expect(catchThenable(second)).toBe(secondThen);
    const secondRecord = host.producer.records()[1]!;
    secondRecord.sink.publish({
      type: "snapshot",
      generation: secondRecord.request.generation,
      authority: "server-committed",
      completeness: "complete",
      value: Object.freeze(["b"]),
    });
    await expect(secondThen).resolves.toEqual(["b"]);
    expect(first()).toEqual(["a"]);
    first.dispose();
    second.dispose();
  });

  it("does not bump the signal after disposal", () => {
    const fake = controllableManagedRead("late-bump");
    createRoot((disposeRoot) => {
      let runs = 0;
      createMemo(() => {
        runs += 1;
        try {
          return fake.read();
        } catch {
          return undefined;
        }
      });
      expect(runs).toBe(1);
      fake.read.dispose();
      fake.notifyReady(["late"]);
      flush();
      expect(runs).toBe(1);
      disposeRoot();
    });
  });

  it("skips subscription-time bump writes inside a Solid owned scope and still bumps later events", () => {
    let notifyReady: ((value: readonly string[]) => void) | undefined;
    let disposeRoot = (): void => undefined;
    let runs = 0;
    createRoot((dispose) => {
      disposeRoot = dispose;
      const fake = controllableManagedPort("owned-sync-notify", { notifyOnSubscribe: true });
      notifyReady = fake.notifyReady;
      const read = fake.open();
      createMemo(() => {
        runs += 1;
        return read();
      });
    });
    expect(runs).toBe(1);
    notifyReady!(["live"]);
    flush();
    expect(runs).toBe(2);
    disposeRoot();
  });

  it("reuses one pending thenable across a reentrant subscribe notification", () => {
    let read: ReturnType<typeof openManagedQueryRead<readonly string[]>> | undefined;
    let reentrant: Promise<readonly string[] | undefined> | undefined;
    const fake = controllableManagedPort("reenter-subscribe", {
      onSubscribe: () => {
        if (read === undefined) return;
        reentrant = catchThenable(read);
      },
    });
    createRoot((disposeRoot) => {
      read = fake.open();
      const first = catchThenable(read);
      expect(reentrant).toBe(first);
      expect(catchThenable(read)).toBe(first);
      expect(fake.listeners.size).toBe(2);
      disposeRoot();
    });
  });

  it("settles an outstanding suspend thenable on every dispose door", async () => {
    for (const door of MANAGED_DISPOSE_DOORS) {
      const harness = managedQueryHarness("TaskList@app", `dispose-pending-${door.name}`);
      selectManagedStrings(harness);
      const thenable = catchThenable(harness.read);
      expect(thenable).toBe(catchThenable(harness.read));
      door.run(harness);
      await expect(thenable).resolves.toBeUndefined();
      await expect(thenable).resolves.toBeUndefined();
      expect(latestManagedRecord(harness).disposed).toBe(true);
      expect(harness.read()).toBeUndefined();
      expect(readManagedQuery(harness.read.occurrence)).toBeUndefined();
      expect(harness.read.occurrence.state().status).toBe("pending");
    }
  });

  it("settles before unsubscribe failure and revokes every dispose door", async () => {
    for (const door of ["read.dispose", "occurrence.dispose", "releaseOwner"] as const) {
      const cleanupError = new Error(`unsubscribe-failed:${door}`);
      const fake = controllableManagedPort(`unsubscribe-${door}`, {
        throwOnUnsubscribe: cleanupError,
      });
      const read = fake.open();
      const thenable = catchThenable(read);
      let disposalError: unknown;
      if (door === "releaseOwner") {
        const failures = fake.registry.releaseOwner(fake.owner);
        expect(failures).toHaveLength(1);
        disposalError = failures[0]!.error;
      } else {
        try {
          if (door === "read.dispose") read.dispose();
          else read.occurrence.dispose();
        } catch (error) {
          disposalError = error;
        }
      }

      expect(disposalError).toBe(cleanupError);
      await expect(thenable).resolves.toBeUndefined();
      expect(fake.bindingDisposeCount()).toBe(1);
      expect(fake.listeners.size).toBe(0);
      expect(fake.registry.live()).toEqual([]);
      expect(read()).toBeUndefined();

      const selects = fake.selectCount();
      expect(
        read.occurrence.select({
          contract: MANAGED_STRINGS,
          arguments: Object.freeze(["after-close"]),
          scope: Object.freeze({}) as QueryScopeId,
        }),
      ).toEqual({
        ok: false,
        failure: { reason: "query-occurrence-disposed" },
      });
      expect(fake.selectCount()).toBe(selects);
      const refetches = fake.refetchCount();
      expect(read.occurrence.refetch()).toBe(false);
      expect(fake.refetchCount()).toBe(refetches);
    }
  });

  it("preserves ready and failed settlement when unsubscribe throws", async () => {
    const readyCleanupError = new Error("ready-unsubscribe-failed");
    const ready = controllableManagedPort("ready-unsubscribe", {
      throwOnUnsubscribe: readyCleanupError,
    });
    const readyRead = ready.open();
    const readyThenable = catchThenable(readyRead);
    const readyValue = Object.freeze(["ready"]);
    ready.notifyReady(readyValue);
    await expect(readyThenable).resolves.toBe(readyValue);
    expect(readyRead()).toBe(readyValue);
    expect(() => readyRead.dispose()).toThrow(readyCleanupError);
    expect(ready.bindingDisposeCount()).toBe(1);
    expect(ready.listeners.size).toBe(0);

    const failedCleanupError = new Error("failed-unsubscribe-failed");
    const failed = controllableManagedPort("failed-unsubscribe", {
      throwOnUnsubscribe: failedCleanupError,
    });
    const failedRead = failed.open();
    const failedThenable = catchThenable(failedRead);
    failed.notifyFailed(MANAGED_OFFLINE_FAILURE);
    await expect(failedThenable).rejects.toBe(MANAGED_OFFLINE_FAILURE);
    try {
      void failedRead();
      throw new Error("failed managed read must throw");
    } catch (error) {
      expect(error).toBe(MANAGED_OFFLINE_FAILURE);
    }
    expect(() => failedRead.dispose()).toThrow(failedCleanupError);
    expect(failed.bindingDisposeCount()).toBe(1);
    expect(failed.listeners.size).toBe(0);
    try {
      void failedRead();
      throw new Error("failed managed read must throw after dispose");
    } catch (error) {
      expect(error).toBe(MANAGED_OFFLINE_FAILURE);
    }
  });

  it("does not mask a binding disposal error with unsubscribe cleanup", async () => {
    const cleanupError = new Error("unsubscribe-failed");
    const disposeError = new Error("binding-dispose-failed");
    const fake = controllableManagedPort("dispose-error-precedence", {
      throwOnUnsubscribe: cleanupError,
      throwOnDispose: disposeError,
    });
    const read = fake.open();
    const thenable = catchThenable(read);
    expect(() => read.dispose()).toThrow(disposeError);
    await expect(thenable).resolves.toBeUndefined();
    expect(fake.bindingDisposeCount()).toBe(1);
    expect(fake.listeners.size).toBe(0);
    expect(fake.registry.live()).toEqual([]);
    expect(read.occurrence.refetch()).toBe(false);
  });

  it("retains ready and stale snapshots after every dispose door", () => {
    for (const door of MANAGED_DISPOSE_DOORS) {
      const ready = managedQueryHarness("TaskList@app", `dispose-ready-${door.name}`);
      selectManagedStrings(ready);
      publishManagedSnapshot(ready, ["live"]);
      const live = ready.read();
      expect(live).toEqual(["live"]);
      door.run(ready);
      expect(latestManagedRecord(ready).disposed).toBe(true);
      expect(ready.read()).toBe(live);
      expect(ready.read.occurrence()).toBe(live);
      expect(ready.read.occurrence.state().status).toBe("ready");
      expect(readManagedQuery(ready.read.occurrence)).toBe(live);

      const stale = managedQueryHarness("TaskList@app", `dispose-stale-${door.name}`);
      selectManagedStrings(stale);
      publishManagedSnapshot(stale, ["stale"]);
      publishManagedDisconnect(stale);
      const held = stale.read();
      expect(stale.read.occurrence.state().status).toBe("stale");
      door.run(stale);
      expect(stale.read()).toBe(held);
      expect(stale.read.occurrence.state().status).toBe("stale");
    }
  });

  it("retains the exact QueryFailure after every dispose door", async () => {
    for (const door of MANAGED_DISPOSE_DOORS) {
      const harness = managedQueryHarness("TaskList@app", `dispose-failed-${door.name}`);
      selectManagedStrings(harness);
      const thenable = catchThenable(harness.read);
      publishManagedFailure(harness, MANAGED_OFFLINE_FAILURE);
      let failure: unknown;
      try {
        await thenable;
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject(MANAGED_OFFLINE_FAILURE);
      try {
        void harness.read();
        throw new Error("failed managed read must throw");
      } catch (error) {
        expect(error).toBe(failure);
      }
      door.run(harness);
      expect(latestManagedRecord(harness).disposed).toBe(true);
      try {
        void harness.read();
        throw new Error("failed managed read must throw after dispose");
      } catch (error) {
        expect(error).toBe(failure);
      }
      expect(harness.read.occurrence.error()).toBe(failure);
      expect(harness.read.occurrence.state().status).toBe("failed");
    }
  });

  it("settles an outstanding ready wait from the last snapshot and keeps it after dispose", async () => {
    const harness = managedQueryHarness("TaskList@app", "dispose-ready-wait");
    selectManagedStrings(harness);
    const thenable = catchThenable(harness.read);
    publishManagedSnapshot(harness, ["ready"]);
    await expect(thenable).resolves.toEqual(["ready"]);
    const live = harness.read();
    harness.read.dispose();
    await expect(thenable).resolves.toEqual(["ready"]);
    expect(harness.read()).toBe(live);
  });

  it("selects and snapshots inside a memo without owned-write diagnostics", () => {
    expect(OBSERVE).toBeDefined();
    const capture = OBSERVE!.diagnostics.capture();
    createRoot((disposeRoot) => {
      const harness = managedQueryHarness("TaskList@app", "owned-select-snapshot");
      const memo = createMemo(() => {
        selectManagedStrings(harness);
        publishManagedSnapshot(harness, ["live"]);
        return harness.read();
      });
      expect(memo()).toEqual(["live"]);
      harness.read.dispose();
      disposeRoot();
    });
    const ownedWrites = capture
      .stop()
      .filter((event) => event.code === "REACTIVE_WRITE_IN_OWNED_SCOPE");
    expect(ownedWrites).toEqual([]);
  });

  it("disposes the opened occurrence when subscribe or resource registration throws", () => {
    const subscribeError = new Error("subscribe-failed");
    const registerError = new Error("register-failed");
    createRoot((disposeRoot) => {
      const subscribe = controllableManagedPort("throw-subscribe", {
        throwOnSubscribe: subscribeError,
      });
      try {
        subscribe.open();
        throw new Error("subscribe failure must throw");
      } catch (error) {
        expect(error).toBe(subscribeError);
      }
      expect(subscribe.listeners.size).toBe(0);
      expect(subscribe.registry.live()).toEqual([]);
      expect(subscribe.bindingDisposeCount()).toBe(1);

      const register = controllableManagedPort("throw-register", {
        throwOnRegister: registerError,
      });
      try {
        register.open();
        throw new Error("register failure must throw");
      } catch (error) {
        expect(error).toBe(registerError);
      }
      expect(register.listeners.size).toBe(0);
      expect(register.registry.live()).toEqual([]);
      expect(register.bindingDisposeCount()).toBe(1);
      disposeRoot();
    });
  });

  it("rethrows the subscribe error when occurrence dispose also throws", () => {
    const subscribeError = new Error("subscribe-failed");
    const disposeError = new Error("dispose-failed");
    createRoot((disposeRoot) => {
      const fake = controllableManagedPort("throw-subscribe-and-dispose", {
        throwOnSubscribe: subscribeError,
        throwOnDispose: disposeError,
      });
      try {
        fake.open();
        throw new Error("subscribe failure must throw");
      } catch (error) {
        expect(error).toBe(subscribeError);
      }
      expect(fake.bindingDisposeCount()).toBe(1);
      disposeRoot();
    });
  });

  it("rolls back a partially installed pending subscription without accumulation", () => {
    const subscribeError = new Error("pending-subscribe-failed");
    createRoot((disposeRoot) => {
      const fake = controllableManagedPort("throw-pending-subscribe", {
        throwAfterFirstSubscribe: subscribeError,
      });
      const read = fake.open();
      expect(fake.listeners.size).toBe(1);
      try {
        void read();
        throw new Error("pending subscribe failure must throw");
      } catch (error) {
        expect(error).toBe(subscribeError);
      }
      expect(fake.subscriptionCount()).toBe(2);
      expect(fake.listeners.size).toBe(0);
      expect(fake.registry.live()).toEqual([]);
      expect(fake.bindingDisposeCount()).toBe(1);
      expect(read()).toBeUndefined();
      expect(read()).toBeUndefined();
      expect(fake.subscriptionCount()).toBe(2);
      disposeRoot();
    });
  });

  it("emits QueryRuntime-backed reads from normalized Router query uses", async () => {
    const files = [
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;"),
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const { input, code } = await emitProject(files, "todo", {
      nativeRouterQueries: nativeQueryCensus({
        uses: [nativeQueryUse({ printedText: printed, snippet: "todos()" })],
      }),
    });
    expect(input.managedQueryReads).toHaveLength(1);
    expect(input.managedQueryReads?.[0]).toMatchObject({
      ownerSlot: "app/main.tsx#App",
      bindingId: "module:app/main.tsx#todos",
      queryUseSiteId: "use-todos",
      queryId: "query-todos",
    });
    expect(code).toContain("client._$bindManagedQueryReads");
    expect(code).not.toContain("queryRuntime");
    expect(code).not.toContain("queryResources");
    expect(code).toContain(JSON.stringify("use-todos"));
    expect(code).toContain(JSON.stringify("query-todos"));
    expect(code).toContain(JSON.stringify("app/main.tsx#App"));
    // The release table supplies the reference id; the module carries none.
    expect(code).not.toContain(JSON.stringify("ref-load-todos"));
    expect(code).not.toContain('"mode"');
    expect(code).toMatch(/createMemo\s*\(\s*\(\)\s*=>\s*_\$mq\$/);
    expect(code).not.toMatch(/createMemo\s*\(\s*\(\)\s*=>\s*todos\s*\(/);
    expect(code).not.toMatch(/routerCache|getCached|queryCache/);
    expect(code).not.toContain("query(loadTodos");
    const registerStart = code.indexOf("function _$registerClientModule");
    const initializerStart = code.indexOf("export default (client)");
    const registerBody = code.slice(registerStart, initializerStart);
    expect(registerStart).toBeGreaterThanOrEqual(0);
    expect(initializerStart).toBeGreaterThan(registerStart);
    expect(registerBody).not.toContain("assertManagedQueryCapability");
    expect(registerBody).not.toMatch(/=\s*client\b/u);
    expect(code.match(/client\._\$bindManagedQueryReads/gu)).toHaveLength(1);
  }, 60_000);

  it("keeps authored client and managed-token spellings outside the plan-bound capability", async () => {
    const files = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { createMemo } from "solid-js";',
          'function loadTodos() { return ["live"]; }',
          'export const todos = query(loadTodos, "todos");',
          'const _$managedClient = "authored-client";',
          'const _$managedQueryFactories = "authored-factories";',
          'const _$define = "authored-define";',
          'const _$import = "authored-import";',
          "export function App(client: string) {",
          '  const _$managedQueryFactories$e55d0bc1 = "guess";',
          "  void _$managedQueryFactories$e55d0bc1;",
          "  const rows = createMemo(() => todos());",
          "  return <div>{client}{_$managedClient}{_$managedQueryFactories}{_$define}{_$import}{rows()}</div>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await projectOf(files, { belowAdmissionWithoutCanonicalRoster: true });
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const { code } = await emitProject(files, "todo", {
      nativeRouterQueries: nativeQueryCensus({
        uses: [nativeQueryUse({ printedText: printed, snippet: "todos()" })],
      }),
      belowAdmissionSiteFacts: [
        {
          def: "app/main.tsx#App",
          marker: "<div",
          siteId: "s1",
          head: { kind: "intrinsic", tag: "div" },
        },
      ],
    });
    expect(code).toContain("authored-client");
    expect(code).toContain("authored-factories");
    expect(code).toContain("authored-define");
    expect(code).toContain("authored-import");
    expect(code).toMatch(
      /const _\$managedQueryFactories\$[0-9a-f]{8}2 = _\$managedQueryFactories/u,
    );
    expect(code).toMatch(/_\$managedQueryFactories\$[0-9a-f]{8}2\["use-todos"\]\(\)/u);
    expect(code).toMatch(/const _\$managedQueryFactories\$e55d0bc1 = "guess"/u);
    expect(code).not.toMatch(/(?:var|const|let)\s+_\$managedClient[^=]*=\s*client\b/u);
  }, 60_000);

  it("emits a managed read for a direct classified read", async () => {
    const files = [routerQueryApp("  return <div>{todos()}</div>;")];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const { code } = await emitProject(files, "todo", {
      nativeRouterQueries: nativeQueryCensus({
        uses: [
          nativeQueryUse({
            printedText: printed,
            snippet: "todos()",
            queryUseSiteId: "use-direct",
            invocation: "direct",
          }),
        ],
      }),
    });
    expect(code).toContain(JSON.stringify("use-direct"));
    expect(code).toContain("client._$bindManagedQueryReads");
    expect(code).not.toMatch(/>\{todos\(\)\}/);
  }, 60_000);

  it("preserves an indexed optional projection around one classified read", async () => {
    const files = [
      routerQueryApp(
        "  const title = createMemo(() => todos()[0]?.title);\n  return <div>{title()}</div>;",
      ),
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const { code } = await emitProject(files, "todo", {
      nativeRouterQueries: nativeQueryCensus({
        uses: [nativeQueryUse({ printedText: printed, snippet: "todos()" })],
      }),
    });
    expect(code).toContain("client._$bindManagedQueryReads");
    expect(code).toContain("?.title");
    expect(code).not.toContain("todos()[0]?.title");
  }, 60_000);

  it.each(["__proto__", "constructor"])(
    "emits %s as an own computed plan-factory key",
    async (queryUseSiteId) => {
      const files = [
        routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;"),
      ];
      const project = await projectOf(files);
      const printed = printedDeclOf(project, "app/main.tsx", "App");
      const { code } = await emitProject(files, "todo", {
        nativeRouterQueries: nativeQueryCensus({
          uses: [nativeQueryUse({ printedText: printed, snippet: "todos()", queryUseSiteId })],
        }),
      });
      expect(code).toContain(`[${JSON.stringify(queryUseSiteId)}, openers[0]]`);
      expect(code).toContain(`[${JSON.stringify(queryUseSiteId)}]()`);
      expect(code).toContain("Object.freeze(Object.fromEntries(");
    },
    60_000,
  );

  it("emits distinct reads for multiple uses and owners", async () => {
    const files = [
      {
        path: "app/main.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'import { createMemo } from "solid-js";',
          'function loadTodos() { return ["live"]; }',
          'export const todos = query(loadTodos, "todos");',
          "export function Panel() {",
          '  const rows = createMemo(() => todos("panel"));',
          "  return <div>{rows()}</div>;",
          "}",
          "export function App() {",
          '  const first = createMemo(() => todos("a"));',
          '  const second = createMemo(() => todos("b"));',
          "  return <div>{first()}{second()}<Panel /></div>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await projectOf(files);
    const appPrinted = printedDeclOf(project, "app/main.tsx", "App");
    const panelPrinted = printedDeclOf(project, "app/main.tsx", "Panel");
    const { input, code } = await emitProject(files, "todo", {
      nativeRouterQueries: nativeQueryCensus({
        uses: [
          nativeQueryUse({
            printedText: appPrinted,
            snippet: 'todos("a")',
            queryUseSiteId: "use-app-a",
            ownerSlot: "app/main.tsx#App",
          }),
          nativeQueryUse({
            printedText: appPrinted,
            snippet: 'todos("b")',
            queryUseSiteId: "use-app-b",
            ownerSlot: "app/main.tsx#App",
          }),
          nativeQueryUse({
            printedText: panelPrinted,
            snippet: 'todos("panel")',
            queryUseSiteId: "use-panel",
            ownerSlot: "app/main.tsx#Panel",
          }),
        ],
      }),
    });
    expect(input.managedQueryReads).toHaveLength(3);
    expect(new Set(input.managedQueryReads?.map((plan) => plan.ownerSlot))).toEqual(
      new Set(["app/main.tsx#App", "app/main.tsx#Panel"]),
    );
    expect(code).toContain(JSON.stringify("use-app-a"));
    expect(code).toContain(JSON.stringify("use-app-b"));
    expect(code).toContain(JSON.stringify("use-panel"));
    expect(code).toContain(JSON.stringify("app/main.tsx#App"));
    expect(code).toContain(JSON.stringify("app/main.tsx#Panel"));
    expect(code.match(/"options":\{/gu)).toHaveLength(3);
    expect(
      code.match(/function _\$registerClientModule\([^)]*_\$managedQueryFactories[^)]*\)/gu),
    ).toHaveLength(1);
  }, 60_000);

  it("keeps plan factories paired across declarations with colliding tags", async () => {
    const leftSlot = "app/f30353.tsx#N30353";
    const rightSlot = "app/f126815.tsx#N126815";
    expect(declarationTag(leftSlot)).toBe("b043930e");
    expect(declarationTag(rightSlot)).toBe("b043930e");
    const files = [
      {
        path: "app/data.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'export function loadTodos() { return ["live"]; }',
          'export const todos = query(loadTodos, "todos");',
          "",
        ].join("\n"),
      },
      ...[
        ["app/f30353.tsx", "N30353", "left"],
        ["app/f126815.tsx", "N126815", "right"],
      ].map(([path, name, arg]) => ({
        path: path!,
        source: [
          'import { createMemo } from "solid-js";',
          'import { todos } from "./data";',
          `export function ${name}() {`,
          `  const rows = createMemo(() => todos(${JSON.stringify(arg)}));`,
          "  return <div>{rows()}</div>;",
          "}",
          "",
        ].join("\n"),
      })),
      {
        path: "app/main.tsx",
        source: [
          'import { N30353 } from "./f30353";',
          'import { N126815 } from "./f126815";',
          "export function App() { return <div><N30353 /><N126815 /></div>; }",
          "",
        ].join("\n"),
      },
    ];
    const project = await projectOf(files);
    const uses = [
      ["app/f30353.tsx", leftSlot, 'todos("left")', "use-left"],
      ["app/f126815.tsx", rightSlot, 'todos("right")', "use-right"],
    ].map(([path, ownerSlot, snippet, queryUseSiteId]) => {
      const printedText = printedDeclOf(project, path!, ownerSlot!.split("#")[1]!);
      const use = nativeQueryUse({
        printedText,
        snippet: snippet!,
        ownerSlot,
        queryUseSiteId,
        bindingId: "import:.%2Fdata.tsx:todos:todos",
      });
      return { ...use, sourceUse: { ...use.sourceUse, path } };
    });
    const { code } = await emitProject(files, "todo", {
      nativeRouterQueries: nativeQueryCensus({
        uses,
        modulePath: "app/data.tsx",
      }),
    });
    expect(code).toMatch(/function N126815\$b043930e[0-9a-f]{24}\(\)[\s\S]*?\["use-right"\]\(\)/u);
    expect(code).toMatch(/function N30353\$b043930e[0-9a-f]{24}\(\)[\s\S]*?\["use-left"\]\(\)/u);
    expect(code).toContain('"options":{"owner":"app/f126815.tsx#N126815","occurrence":"use-right"');
    expect(code).toContain('"options":{"owner":"app/f30353.tsx#N30353","occurrence":"use-left"');
    expect(code).toContain('["use-right", openers[0]]');
    expect(code).toContain('["use-left", openers[1]]');
  }, 60_000);

  it("refuses a certified census that omits a query binding reference", async () => {
    const census = nativeQueryCensus({ uses: [] });
    await expect(
      emitProject(
        [
          routerQueryApp(
            "  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;",
          ),
        ],
        "todo",
        { nativeRouterQueries: { ...census, bindings: [] } },
      ),
    ).rejects.toMatchObject({
      code: "KST_QUERY_CAPABILITY_INVALID",
      phase: "transform",
      params: { reason: "malformed-admission" },
    });
  }, 60_000);

  it("coded-refuses omitted, extra, and duplicate binding-roster references", async () => {
    const files = [
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;"),
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const use = nativeQueryUse({ printedText: printed, snippet: "todos()" });
    const valid = nativeQueryCensus({ uses: [use] });
    for (const bindings of [
      [],
      [{ ...valid.bindings[0]!, references: [use.queryUseSiteId, "extra-use"] }],
      [valid.bindings[0]!, valid.bindings[0]!],
    ]) {
      await expect(
        emitProject(files, "todo", {
          nativeRouterQueries: { ...valid, bindings },
        }),
      ).rejects.toMatchObject({
        code: "KST_QUERY_CAPABILITY_INVALID",
        phase: "transform",
        params: { reason: "malformed-admission" },
      });
    }
  }, 60_000);

  it("refuses an extra source outside the complete query roster", async () => {
    const files = [
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;"),
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const valid = nativeQueryCensus({
      uses: [nativeQueryUse({ printedText: printed, snippet: "todos()" })],
    });
    await expect(
      emitProject(files, "todo", {
        nativeRouterQueries: {
          ...valid,
          sources: [
            ...valid.sources,
            {
              serverReferenceId: "ref-extra",
              modulePath: "app/extra.ts",
              exportName: "extra",
            },
          ],
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_QUERY_CAPABILITY_INVALID",
      phase: "transform",
      params: { reason: "malformed-admission" },
    });
  }, 60_000);

  it("keeps ordinary Router query uses ordinary when no census is injected", async () => {
    const { input, code } = await emitProject([
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;"),
    ]);
    expect(input.nativeRouterQueries).toBeUndefined();
    expect(input.managedQueryReads).toBeUndefined();
    expect(code).not.toContain("openManagedQueryRead");
    expect(code).toMatch(/todos\$[0-9a-f]+\(\)/);
    expect(code).toContain("query(loadTodos");
  }, 60_000);

  it("refuses an injected use whose query projection is missing", async () => {
    const files = [
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;"),
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    let caught: unknown;
    try {
      await emitProject(files, "todo", {
        nativeRouterQueries: nativeQueryCensus({
          uses: [
            nativeQueryUse({
              printedText: printed,
              snippet: "todos()",
              queryUseSiteId: "use-missing",
              queryId: "query-absent",
            }),
          ],
        }),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: "KST_QUERY_CAPABILITY_INVALID",
      params: { reason: "malformed-admission" },
      message: expect.stringMatching(/missing projection/),
    });
  }, 60_000);

  it("refuses mismatched printed use identity and whitespace census ids", async () => {
    const files = [
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;"),
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const use = nativeQueryUse({ printedText: printed, snippet: "todos()" });
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        nativeRouterQueries: nativeQueryCensus({
          uses: [{ ...use, printed: { ...use.printed, useSiteId: "use-other" } }],
        }),
      }),
    ).toThrow(/disagrees with printed useSiteId/);
    expect(() =>
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        nativeRouterQueries: nativeQueryCensus({
          uses: [
            {
              ...use,
              queryUseSiteId: "use bad",
              printed: { ...use.printed, useSiteId: "use bad" },
            },
          ],
        }),
      }),
    ).toThrow(/missing identity/);
  });

  it("asserts all managed-read owners before chunk compilation", async () => {
    const files = [
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;"),
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const valid = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "todo",
      nativeRouterQueries: nativeQueryCensus({
        uses: [nativeQueryUse({ printedText: printed, snippet: "todos()" })],
      }),
    });
    const plan = valid.managedQueryReads?.[0];
    expect(plan).toBeDefined();
    const invalid: EmitRevisionInput = {
      ...valid,
      managedQueryReads: [{ ...plan!, ownerSlot: OTHER }],
    };
    await expect(compileRevisionChunks(invalid)).rejects.toThrow(/has no client declaration/);
  });

  it("emits deterministic bytes for the same normalized census input", async () => {
    const files = [
      routerQueryApp("  const rows = createMemo(() => todos());\n  return <div>{rows()}</div>;"),
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const census = nativeQueryCensus({
      uses: [nativeQueryUse({ printedText: printed, snippet: "todos()" })],
    });
    const first = await emitProject(files, "todo", { nativeRouterQueries: census });
    const second = await emitProject(files, "todo", { nativeRouterQueries: census });
    expect(first.out.cold.hash).toBe(second.out.cold.hash);
    expect(first.code).toBe(second.code);
  }, 60_000);

  it("rewrites aliased imported projection names through barrels without client resolution", async () => {
    const files = [
      {
        path: "app/data.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'function loadTodos() { return ["live"]; }',
          'export const todos = query(loadTodos, "todos");',
          "",
        ].join("\n"),
      },
      {
        path: "app/barrel.tsx",
        source: ['import { todos } from "./data";', "export const listTasks = todos;", ""].join(
          "\n",
        ),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { createMemo } from "solid-js";',
          'import { listTasks } from "./barrel";',
          "export function App() {",
          "  const rows = createMemo(() => listTasks());",
          "  return <div>{rows()}</div>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const { code } = await emitProject(files, "todo", {
      nativeRouterQueries: nativeQueryCensus({
        modulePath: "app/data.tsx",
        exportName: "todos",
        uses: [
          nativeQueryUse({
            printedText: printed,
            snippet: "listTasks()",
            queryUseSiteId: "use-list",
            bindingId: managedQueryImportBindingId({
              source: "./barrel.tsx",
              imported: "listTasks",
              local: "listTasks",
            }),
          }),
        ],
      }),
    });
    expect(code).toContain("client._$bindManagedQueryReads");
    expect(code).not.toMatch(/createMemo\s*\(\s*\(\)\s*=>\s*listTasks\s*\(/);
    expect(code).toMatch(/createMemo\s*\(\s*\(\)\s*=>\s*_\$mq\$/);
  }, 60_000);

  it("offsets printed-decl coordinates across a prepended import block", async () => {
    const files = [
      {
        path: "app/data.tsx",
        source: [
          'import { query } from "@solidjs/router";',
          'function loadTodos() { return ["live"]; }',
          'export const todos = query(loadTodos, "todos");',
          "",
        ].join("\n"),
      },
      {
        path: "app/main.tsx",
        source: [
          'import { createMemo } from "solid-js";',
          'import { todos } from "./data";',
          "export function App() {",
          "  const rows = createMemo(() => todos());",
          "  return <div>{rows()}</div>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    expect(printed.startsWith("import")).toBe(false);
    const { input, code } = await emitProject(files, "todo", {
      nativeRouterQueries: nativeQueryCensus({
        modulePath: "app/data.tsx",
        uses: [
          nativeQueryUse({
            printedText: printed,
            snippet: "todos()",
            bindingId: managedQueryImportBindingId({
              source: "./data.tsx",
              imported: "todos",
              local: "todos",
            }),
          }),
        ],
      }),
    });
    const plan = input.managedQueryReads?.[0];
    expect(plan).toBeDefined();
    expect(plan!.printed.startLine).toBeGreaterThan(
      nativeQueryUse({ printedText: printed, snippet: "todos()" }).printed.startLine,
    );
    expect(code).toContain("client._$bindManagedQueryReads");
    expect(code).not.toMatch(/todos\s*\(\s*\)/);
  }, 60_000);

  it("refuses source-use and server-reference authority mismatches", async () => {
    const files = [routerQueryApp("  const rows = todos();\n  return <div>{rows}</div>;")];
    const project = await projectOf(files);
    const printed = printedDeclOf(project, "app/main.tsx", "App");
    const use = nativeQueryUse({ printedText: printed, snippet: "todos()", invocation: "direct" });
    const compile = (changed: NativeQueryUseSite) =>
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "todo",
        nativeRouterQueries: nativeQueryCensus({ uses: [changed] }),
      });
    expect(() => compile({ ...use, sourceServerReferenceId: "wrong-ref" })).toThrow(
      /disagrees with its source server reference/,
    );
    expect(() =>
      compile({
        ...use,
        sourceUse: { ...use.sourceUse, role: "value" },
      }),
    ).toThrow(/disagrees with source-use role/);
  });
});
