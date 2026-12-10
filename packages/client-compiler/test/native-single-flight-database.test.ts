// @vitest-environment jsdom
import { Buffer } from "node:buffer";
import { runInThisContext } from "node:vm";

import { parseSync } from "@babel/core";
import { resetErrorHalt } from "@solidjs/signals";
import {
  action as routerAction,
  browserHistory,
  createBeforeLeave,
  createRouter,
  defineRoutes,
  intentPreload,
  query as routerQuery,
  useLocation,
  useRouteMatches,
} from "@solidjs/router";
import * as solidWeb from "@solidjs/web";
import { createHttpInvocationTransport, type InvocationTransportPort } from "@karst/client-runtime";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { NormProject, ProjectSource } from "@karst/nf-transform";
import {
  createTransportQuery,
  decodeTransportTuple,
  decodeTransportTupleJson,
  revalidateSelectionMatcher,
  TRANSPORT_CODEC_HEADER,
} from "@karst/server-operation";
import {
  ACTIVE_QUERY_KEYS_HEADER,
  decodeActiveQueryKeyRequest,
} from "@karst/server-operation/query";
import {
  asReleaseImageId,
  nativeCallableKeyOf,
  nativeServerIdentitiesV1,
  ECOSYSTEM_LIBRARY_IDS_EXPORT,
  ecosystemLibraryIdsFromBytes,
  type AdmittedNativeSolidDataOperationsArtifact,
  type RevisionManifest,
} from "@karst/atlas";
import { createSignal, flush } from "solid-js";
import * as solid from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { compileRevisionImage } from "../../authoring/src/client-revision";
import { deriveProject } from "../../authoring/src/project-derive";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import type { EcosystemBundleBuilder } from "../src/compile/emit-revision";
import type { EmittedModule } from "../src/compile/contracts";
import { deriveNativeSingleFlightPublication } from "../src/compile/native-single-flight";
import {
  NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT,
  isNativeSingleFlightPublication,
} from "../../client-runtime/src/image-shared/native-single-flight-publication";
import { createGeneratedSolidServerReference } from "../../client-runtime/src/image/admitted-server-operation";
import {
  bootClientRevision,
  resetBootState,
  type ClientBootPorts,
} from "../../client-runtime/src/image/boot";
import { currentClient } from "../../client-runtime/src/image/install";
import { resetSingleInstanceForTests } from "../../client-runtime/src/image/single-instance";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";
import { nativeDataOperationsSources } from "./fixtures/native-data-operations";

const T7A_PINS = Object.freeze({
  programId: "program-t7a",
  activationId: "activation-t7a",
});

interface FrontierStore {
  write(value: string): Promise<readonly string[]>;
  writeThenAbort(value: string): Promise<never>;
  read(): Promise<readonly string[]>;
  close(): Promise<void>;
}

interface EvaluatedGeneratedModule {
  readonly entry: (client: unknown) => void;
  readonly exports: Readonly<Record<string, unknown>>;
}

interface GeneratedNativeHarness {
  readonly source: ProjectSource;
  readonly artifact: AdmittedNativeSolidDataOperationsArtifact;
  readonly publication: ReturnType<typeof deriveNativeSingleFlightPublication>;
  readonly cacheKey: string;
  readonly host: HTMLElement;
  readonly invoke: (value: string) => Promise<unknown>;
  readonly postCount: () => number;
  readonly close: () => Promise<void>;
}

function compileProject(derived: Awaited<ReturnType<typeof deriveProject>>): NormProject {
  return Object.freeze({
    files: Object.freeze(
      derived.files.map((file) =>
        Object.freeze({
          path: file.path,
          nf: file.module.nf,
          imports: file.imports,
        }),
      ),
    ),
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: Object.freeze([]),
  });
}

/** Evaluate the emitted ESM while preserving its real generated initializer and exports. */
function evaluatedGeneratedModule(code: string): EvaluatedGeneratedModule {
  const ast = parseSync(code, {
    babelrc: false,
    configFile: false,
    sourceType: "module",
    filename: "native-single-flight-generated.js",
    parserOpts: { sourceType: "module" },
  });
  if (ast === null) throw new Error("generated native module did not parse");
  const runtime: Readonly<Record<string, unknown>> = Object.freeze({
    ...solid,
    ...solidWeb,
    action: routerAction,
    browserHistory,
    createBeforeLeave,
    createRouter,
    defineRoutes,
    intentPreload,
    query: routerQuery,
    useLocation,
    useRouteMatches,
    _$createGeneratedSolidServerReference: createGeneratedSolidServerReference,
    _$createTransportQuery: createTransportQuery,
  });
  const exported: string[] = [];
  const cuts: Array<{ readonly start: number; readonly end: number; readonly text: string }> = [];
  const bindingNames: string[] = [];
  const bindingValues: unknown[] = [];
  for (const statement of ast.program.body) {
    if (statement.start == null || statement.end == null) continue;
    if (statement.type === "ImportDeclaration") {
      for (const specifier of statement.specifiers) {
        if (specifier.type !== "ImportSpecifier") {
          throw new Error("generated native module has an unsupported import shape");
        }
        const imported =
          specifier.imported.type === "Identifier"
            ? specifier.imported.name
            : specifier.imported.value;
        if (!Object.hasOwn(runtime, imported)) {
          throw new Error(
            `generated native module import ${JSON.stringify(imported)} is not composed`,
          );
        }
        bindingNames.push(specifier.local.name);
        bindingValues.push(runtime[imported]);
      }
      cuts.push({ start: statement.start, end: statement.end, text: "" });
      continue;
    }
    if (statement.type === "ExportDefaultDeclaration") {
      cuts.push({
        start: statement.start,
        end: statement.start + "export default".length,
        text: "const __entry =",
      });
      continue;
    }
    if (statement.type !== "ExportNamedDeclaration") continue;
    const declaration = statement.declaration;
    if (declaration?.type === "VariableDeclaration" && declaration.start != null) {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === "Identifier") exported.push(declarator.id.name);
      }
      cuts.push({ start: statement.start, end: declaration.start, text: "" });
    } else {
      cuts.push({ start: statement.start, end: statement.end, text: "" });
    }
  }
  let body = code;
  for (const cut of cuts.sort((left, right) => right.start - left.start)) {
    body = `${body.slice(0, cut.start)}${cut.text}${body.slice(cut.end)}`;
  }
  body += `\nreturn { entry: __entry, exports: { ${exported
    .map((name) => `${JSON.stringify(name)}: ${name}`)
    .join(", ")} } };`;
  const evaluate = runInThisContext(`(function (${bindingNames.join(", ")}) {\n${body}\n})`, {
    filename: "native-single-flight-generated.js",
  }) as (...bindings: readonly unknown[]) => unknown;
  const result = Reflect.apply(evaluate, undefined, bindingValues);
  if (result === null || typeof result !== "object") {
    throw new Error("generated native module did not expose an initializer");
  }
  const entry = Reflect.get(result, "entry");
  const exports = Reflect.get(result, "exports");
  if (typeof entry !== "function" || exports === null || typeof exports !== "object") {
    throw new Error("generated native module has malformed exports");
  }
  return Object.freeze({
    entry: entry as (client: unknown) => void,
    exports: exports as Readonly<Record<string, unknown>>,
  });
}

let ecosystemBuilder: Promise<EcosystemBundleBuilder> | undefined;

function clientEcosystemBuilderFixture(): Promise<EcosystemBundleBuilder> {
  ecosystemBuilder ??= Promise.all([
    frozenClientLibraryFixture(),
    frozenEcosystemModuleFixture(),
  ]).then(([library, ecosystem]) => Object.assign(async () => ecosystem, { library }));
  return ecosystemBuilder;
}

async function withRealmCompatibleTextEncoder<T>(run: () => Promise<T>): Promise<T> {
  const original = globalThis.TextEncoder;
  class RealmCompatibleTextEncoder {
    readonly encoding = "utf-8";
    encode(input = ""): Uint8Array {
      return new Uint8Array(Buffer.from(input, "utf8"));
    }
  }
  Object.defineProperty(globalThis, "TextEncoder", {
    configurable: true,
    value: RealmCompatibleTextEncoder,
  });
  try {
    return await run();
  } finally {
    Object.defineProperty(globalThis, "TextEncoder", {
      configurable: true,
      value: original,
    });
  }
}

async function createMemoryStore(): Promise<FrontierStore> {
  let current = "initial";
  return Object.freeze({
    async write(value: string) {
      current = value;
      return Object.freeze([current]);
    },
    async writeThenAbort(value: string) {
      const before = current;
      current = value;
      current = before;
      throw new Error("deliberate transaction abort");
    },
    async read() {
      return Object.freeze([current]);
    },
    async close() {
      // no external vehicle
    },
  });
}

function resultResponse(value: unknown, invocationId: string): Response {
  return new Response(JSON.stringify(value), {
    headers: {
      "x-server-function-format": "8",
      "x-karst-invocation-id": invocationId,
    },
  });
}

function firstArgument(body: BodyInit | null | undefined): string {
  if (typeof body !== "string") throw new Error("generated action body is not a string");
  const decoded = JSON.parse(body) as unknown;
  const value = Array.isArray(decoded) ? decoded[0] : decoded;
  if (typeof value !== "string") throw new Error("generated action body lost its string argument");
  return value;
}

async function createGeneratedNativeHarness(
  store: FrontierStore,
  name: string,
  options: { readonly abortValue?: string } = {},
): Promise<GeneratedNativeHarness> {
  const source = nativeDataOperationsSources("generated-native-data");
  const derived = await deriveProject(source, { routing: undefined, artifactPins: T7A_PINS });
  const witness = derived.nativeSolidDataCompileWitness;
  if (
    witness === undefined ||
    derived.nativeServerReferences === undefined ||
    derived.nativeRouterActions === undefined
  )
    throw new Error("generated native data fixture did not produce all compiler lanes");

  let modules: readonly EmittedModule[] = [];
  let artifact: AdmittedNativeSolidDataOperationsArtifact | undefined;
  const imageId = asReleaseImageId(
    `b3:${name === "postgres-commit" ? "8" : "7"}${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH - 1)}`,
  );
  const manifest = await withRealmCompatibleTextEncoder(async () =>
    compileRevisionImage({
      project: compileProject(derived),
      projectId: `project-t7a-${name}`,
      // The entry renders the Router table as a component, which compiles against the roster.
      authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
        sessionId: `project-t7a-${name}`,
        walEpoch: "t7a",
        seq: 0,
        projectId: `npr2_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
      admittedServerReferences: derived.nativeServerReferences,
      nativeSolidDataProjection: witness,
      nativeRouterActions: derived.nativeRouterActions,
      clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
      ports: {
        publish: async (published, admitted) => {
          modules = published;
          artifact = admitted;
          return { imageId };
        },
      },
    }),
  );
  if (artifact === undefined)
    throw new Error("production compile did not publish native data operations");
  const cold = modules.find((module) => module.url === manifest.cold.url);
  if (cold === undefined) throw new Error("production compile did not publish its cold module");
  const generated = evaluatedGeneratedModule(new TextDecoder().decode(cold.bytes));
  // The manifest carries the publication; the cold module does not export it.
  const publication = manifest.singleFlightPublication;
  if (
    !isNativeSingleFlightPublication(publication) ||
    NATIVE_SINGLE_FLIGHT_PUBLICATION_EXPORT in generated.exports
  ) {
    throw new Error("production manifest did not carry its admitted T6 publication");
  }
  const actionRecord = artifact.operations.actions[0];
  const queryRecord = artifact.operations.queries[0];
  const identities = nativeServerIdentitiesV1(artifact.operations);
  const actionReference = artifact.operations.serverReferences.find(
    (row) => row.serverReferenceId === actionRecord?.serverReferenceId,
  );
  if (actionReference === undefined) {
    throw new Error("production compile published an action without its server reference");
  }
  if (
    actionRecord === undefined ||
    queryRecord === undefined ||
    identities.routes[0] === undefined
  ) {
    throw new Error("production compile published an incomplete native data roster");
  }
  let cacheKey: string | undefined;
  let invocation = 0;
  let posts = 0;
  let sawInitialQuery = false;
  let resolveInitial!: (response: Response) => void;
  const initialQuery = new Promise<Response>((resolve) => {
    resolveInitial = resolve;
  });
  const transport: InvocationTransportPort = createHttpInvocationTransport({
    fetch: async (_url, init) => {
      invocation += 1;
      if (init.method === "GET") {
        sawInitialQuery = true;
        return initialQuery;
      }
      posts += 1;
      if (new Headers(init.headers).get("x-single-flight") !== "true") {
        throw new Error("generated managed action omitted single-flight request authority");
      }
      const value = firstArgument(init.body);
      if (value === options.abortValue) await store.writeThenAbort(value);
      const rows = await store.write(value);
      if (cacheKey === undefined) throw new Error("generated query cache key is not installed");
      return new Response(
        JSON.stringify({
          value: Object.freeze({ saved: value }),
          data: Object.freeze({ [cacheKey]: rows }),
        }),
        {
          headers: {
            "x-server-function-format": "8",
            "x-single-flight": "true",
            "x-karst-invocation-id": `inv:t7a:${invocation}`,
          },
        },
      );
    },
  });
  const moduleByUrl = new Map(modules.map((module) => [module.url, module] as const));
  const coldModule = Object.freeze({ default: generated.entry, ...generated.exports });
  const host = document.createElement("main");
  document.body.append(host);
  const reports: unknown[] = [];
  const ports: ClientBootPorts = {
    mount: host,
    invocation: transport,
    report: (diagnostic) => {
      reports.push(diagnostic);
    },
    moduleBroker: Object.freeze({
      importServed: async (
        reference: Parameters<ClientBootPorts["moduleBroker"]["importServed"]>[0],
      ) => {
        if (reference.url === manifest.cold.url) return coldModule;
        const module = moduleByUrl.get(reference.url);
        if (module === undefined) throw new Error(`missing generated module ${reference.url}`);
        if (reference.url === manifest.library[1]?.url) {
          return Object.freeze({
            [ECOSYSTEM_LIBRARY_IDS_EXPORT]: ecosystemLibraryIdsFromBytes(module.bytes),
          });
        }
        return Object.freeze({});
      },
      importAuthored: async () => {
        throw new Error("T7A source has no authored dynamic import");
      },
    }),
  };
  // Delivery's carrier: the published manifest names the image's server identities.
  await bootClientRevision(
    { ...manifest, serverIdentities: identities } as RevisionManifest,
    ports,
  );
  await vi.waitFor(() => expect(sawInitialQuery).toBe(true));
  expect(reports).toEqual([]);
  const scope = (currentClient()._$ref("app/main.tsx#<module-scope>")({}) as () => unknown)();
  if (scope === null || typeof scope !== "object") {
    throw new Error("production boot did not install its authored module scope");
  }
  const generatedAction = Object.values(scope).find(
    (value) =>
      typeof value === "function" &&
      Reflect.get(value, "url") ===
        `/_server/${encodeURIComponent(nativeCallableKeyOf(actionReference))}`,
  );
  const generatedQuery = Object.values(scope).find(
    (value) => typeof value === "function" && Reflect.get(value, "key") === queryRecord.routerKey,
  );
  if (typeof generatedAction !== "function" || typeof generatedQuery !== "function") {
    throw new Error(
      "production boot did not install its generated action/query in the authored module scope",
    );
  }
  const installedCacheKey = Reflect.apply(
    Reflect.get(generatedQuery, "keyFor"),
    generatedQuery,
    [],
  );
  if (typeof installedCacheKey !== "string" || installedCacheKey.length === 0) {
    throw new Error("generated query did not expose one public cache key");
  }
  cacheKey = installedCacheKey;

  const [submissions, setSubmissions] = createSignal<unknown[]>([]);
  const router = {
    navigatorFactory: () => () => undefined,
    submissions: [submissions, setSubmissions],
  };
  const action = generatedAction as (...args: readonly unknown[]) => Promise<unknown>;
  let closed = false;
  return Object.freeze({
    source,
    artifact,
    publication,
    cacheKey: installedCacheKey,
    host,
    invoke: (value: string) => Reflect.apply(action, { r: router }, [value]) as Promise<unknown>,
    postCount: () => posts,
    async close() {
      if (closed) return;
      closed = true;
      resolveInitial(resultResponse(await store.read(), "inv:t7a:initial"));
      await Promise.resolve();
      routerQuery.delete(installedCacheKey);
      resetBootState();
      resetSingleInstanceForTests();
      resetErrorHalt();
      flush();
      host.remove();
    },
  });
}

/**
 * Two simultaneous reads of one typed query: a `Date` and its exact ISO text. Without the
 * Router `action()` the app publishes no single-flight action, so `touch` is only a direct call.
 */
function typedSelectionSource(withAction: boolean): ProjectSource {
  return Object.freeze([
    Object.freeze({
      path: "app/main.tsx",
      source: [
        `import { ${withAction ? "action, " : ""}defineRoutes, query } from "@solidjs/router";`,
        'import { createMemo } from "solid-js";',
        'export async function readKind(value: unknown): Promise<string> { "use server"; return value instanceof Date ? "date" : typeof value; }',
        'export async function touch(): Promise<boolean> { "use server"; return true; }',
        'export const kind = query(readKind, "typed-kind");',
        ...(withAction ? ['export const save = action(touch, "typed-save");'] : []),
        "export function App() {",
        "  const dated = createMemo(() => kind(new Date(0)));",
        "  const text = createMemo(() => kind(new Date(0).toISOString()));",
        '  return <main><output id="typed-dated">{dated()}</output><output id="typed-text">{text()}</output>' +
          (withAction ? "" : "<button onClick={() => void touch()}>touch</button>") +
          "</main>;",
        "}",
        'export const routes = defineRoutes([{ path: "/", component: App }]);',
        "",
      ].join("\n"),
    }),
  ]);
}

interface TypedSelectionCompile {
  readonly manifest: Awaited<ReturnType<typeof compileRevisionImage>>;
  readonly modules: readonly EmittedModule[];
  readonly artifact: AdmittedNativeSolidDataOperationsArtifact;
}

const typedSelectionCompiles = new Map<boolean, Promise<TypedSelectionCompile>>();

function compileTypedSelection(withAction = true): Promise<TypedSelectionCompile> {
  const cached = typedSelectionCompiles.get(withAction);
  if (cached !== undefined) return cached;
  const compiling = (async () => {
    const derived = await deriveProject(typedSelectionSource(withAction), {
      routing: undefined,
      artifactPins: T7A_PINS,
    });
    const witness = derived.nativeSolidDataCompileWitness;
    if (
      witness === undefined ||
      derived.nativeServerReferences === undefined ||
      (withAction && derived.nativeRouterActions === undefined)
    ) {
      throw new Error("typed selection fixture did not produce all compiler lanes");
    }
    let modules: readonly EmittedModule[] = [];
    let artifact: AdmittedNativeSolidDataOperationsArtifact | undefined;
    const manifest = await withRealmCompatibleTextEncoder(async () =>
      compileRevisionImage({
        project: compileProject(derived),
        projectId: withAction ? "project-t7a-typed-selection" : "project-t7a-typed-direct",
        admittedServerReferences: derived.nativeServerReferences,
        nativeSolidDataProjection: witness,
        nativeRouterActions: derived.nativeRouterActions,
        clientEcosystemBuilder: await clientEcosystemBuilderFixture(),
        ports: {
          publish: async (published, admitted) => {
            modules = published;
            artifact = admitted;
            return {
              imageId: asReleaseImageId(`b3:9${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH - 1)}`),
            };
          },
        },
      }),
    );
    if (artifact === undefined)
      throw new Error("typed selection compile published no native data operations");
    return Object.freeze({ manifest, modules, artifact });
  })();
  typedSelectionCompiles.set(withAction, compiling);
  return compiling;
}

/** The host's server-side key rule for the typed query: one family key and two instance keys. */
async function typedSelectionKeys() {
  const routerKey = (await compileTypedSelection()).artifact.operations.queries[0]?.routerKey;
  if (routerKey === undefined) throw new Error("typed selection compile published no query");
  const hostKeys = createTransportQuery(routerQuery, (..._args: unknown[]) => undefined, routerKey);
  return Object.freeze({
    hostKeys,
    key: routerKey,
    dateKey: hostKeys.keyFor(new Date(0)),
    textKey: hostKeys.keyFor(new Date(0).toISOString()),
  });
}

function kindOf(value: unknown): string {
  return value instanceof Date ? "date" : typeof value;
}

/**
 * Boot the compiled typed-selection client against a host stand-in that answers the
 * committed `selection` as Karst hosts do: collect (and freshen) exactly the active
 * reads it names, forward it as `X-Revalidate`, and answer reads at the current write.
 */
async function bootTypedSelection(selection: string | undefined, withAction = true) {
  const compiled = await compileTypedSelection(withAction);
  const cold = compiled.modules.find((module) => module.url === compiled.manifest.cold.url);
  const queryRecord = compiled.artifact.operations.queries[0];
  const touchRecord = compiled.artifact.operations.serverReferences.find(
    (reference) => reference.exportName === "touch",
  );
  if (
    cold === undefined ||
    queryRecord === undefined ||
    touchRecord === undefined ||
    compiled.artifact.operations.actions.length !== (withAction ? 1 : 0)
  ) {
    throw new Error("typed selection compile published an incomplete roster");
  }
  const generated = evaluatedGeneratedModule(new TextDecoder().decode(cold.bytes));
  const { hostKeys } = await typedSelectionKeys();
  let generation = "initial";
  const gets: string[] = [];
  const collected: string[][] = [];
  const headers = (invocationId: string, extra: Record<string, string> = {}) => ({
    "x-server-function-format": "8",
    "x-karst-invocation-id": invocationId,
    ...(selection === undefined ? {} : { "x-revalidate": selection }),
    ...extra,
  });
  const transport = createHttpInvocationTransport({
    fetch: async (url, init) => {
      const sent = new Headers(init.headers);
      if (init.method === "GET") {
        const args = decodeTransportTupleJson(
          new URL(url, "http://karst.invalid").searchParams.get("args") ?? "[]",
          sent.get(TRANSPORT_CODEC_HEADER),
        );
        if (!args.ok || !Array.isArray(args.value))
          throw new Error("typed read arguments did not decode");
        gets.push(hostKeys.keyFor(...args.value));
        return resultResponse(
          `${kindOf(args.value[0])}:${generation}`,
          `inv:typed:get:${gets.length}`,
        );
      }
      generation = "after";
      if (sent.get("x-single-flight") !== "true") {
        return new Response(JSON.stringify(true), { headers: headers("inv:typed:direct") });
      }
      const active = decodeActiveQueryKeyRequest(sent.get(ACTIVE_QUERY_KEYS_HEADER));
      if (!active.ok) throw new Error("typed action omitted its active-key request");
      const selects = revalidateSelectionMatcher(selection);
      const data: Record<string, string> = {};
      for (const row of active.request.keys) {
        const args = decodeTransportTuple(row.encodedArguments);
        if (!args.ok || !Array.isArray(args.value))
          throw new Error("typed active arguments did not decode");
        const key = hostKeys.keyFor(...args.value);
        if (selects(key)) data[key] = `${kindOf(args.value[0])}:after`;
      }
      collected.push(Object.keys(data).sort());
      return new Response(JSON.stringify({ value: true, data }), {
        headers: headers("inv:typed:action", { "x-single-flight": "true" }),
      });
    },
  });
  const moduleByUrl = new Map(compiled.modules.map((module) => [module.url, module] as const));
  const coldModule = Object.freeze({ default: generated.entry, ...generated.exports });
  const host = document.createElement("main");
  document.body.append(host);
  const reports: unknown[] = [];
  await bootClientRevision(
    {
      ...compiled.manifest,
      serverIdentities: nativeServerIdentitiesV1(compiled.artifact.operations),
    } as RevisionManifest,
    {
      mount: host,
      invocation: transport,
      report: (diagnostic) => {
        reports.push(diagnostic);
      },
      moduleBroker: Object.freeze({
        importServed: async (
          reference: Parameters<ClientBootPorts["moduleBroker"]["importServed"]>[0],
        ) => {
          if (reference.url === compiled.manifest.cold.url) return coldModule;
          const module = moduleByUrl.get(reference.url);
          if (module === undefined) throw new Error(`missing generated module ${reference.url}`);
          if (reference.url === compiled.manifest.library[1]?.url) {
            return Object.freeze({
              [ECOSYSTEM_LIBRARY_IDS_EXPORT]: ecosystemLibraryIdsFromBytes(module.bytes),
            });
          }
          return Object.freeze({});
        },
        importAuthored: async () => {
          throw new Error("typed selection source has no dynamic import");
        },
      }),
    },
  );
  expect(reports).toEqual([]);
  const text = () => [
    host.querySelector("#typed-dated")?.textContent,
    host.querySelector("#typed-text")?.textContent,
  ];
  await vi.waitFor(() => expect(text()).toEqual(["date:initial", "string:initial"]));
  const scope = (
    currentClient()._$ref("app/main.tsx#<module-scope>")({}) as () => unknown
  )() as Record<string, unknown>;
  // The Solid reference id of compiled code is the callable key, never the release's reference id.
  const actionUrl = `/_server/${encodeURIComponent(nativeCallableKeyOf(touchRecord))}`;
  const entries = Object.values(scope).filter(
    (value): value is Function => typeof value === "function",
  );
  const action = entries.find(
    (value) =>
      Reflect.get(value, "url") === actionUrl && typeof Reflect.get(value, "with") === "function",
  );
  const direct = entries.find(
    (value) => Reflect.get(value, "url") === actionUrl && Reflect.get(value, "with") === undefined,
  );
  const clientQuery = entries.find((value) => Reflect.get(value, "key") === queryRecord.routerKey);
  if ((action === undefined) === withAction || direct === undefined || clientQuery === undefined) {
    throw new Error("typed selection boot did not install its action, server reference and query");
  }
  const keyFor = Reflect.get(clientQuery, "keyFor") as (...args: unknown[]) => string;
  const [submissions, setSubmissions] = createSignal<unknown[]>([]);
  return Object.freeze({
    text,
    gets,
    collected,
    clientKeys: [keyFor(new Date(0)), keyFor(new Date(0).toISOString())],
    runAction: () =>
      Reflect.apply(
        action!,
        {
          r: {
            navigatorFactory: () => () => undefined,
            submissions: [submissions, setSubmissions],
          },
        },
        [],
      ) as Promise<unknown>,
    runDirect: () => Reflect.apply(direct, undefined, []) as Promise<unknown>,
    close() {
      routerQuery.clear();
      resetBootState();
      resetSingleInstanceForTests();
      resetErrorHalt();
      flush();
      host.remove();
    },
  });
}

async function proveCommittedInstall(
  createStore: () => Promise<FrontierStore>,
  name: string,
): Promise<void> {
  const store = await createStore();
  let harness: GeneratedNativeHarness | undefined;
  try {
    const readyHarness = await createGeneratedNativeHarness(store, name);
    harness = readyHarness;
    await expect(readyHarness.invoke("committed")).resolves.toEqual({ saved: "committed" });
    flush();
    expect(readyHarness.postCount()).toBe(1);
    expect(await store.read()).toEqual(["committed"]);
    await vi.waitFor(() => expect(readyHarness.host.textContent).toContain("committed"));
    expect(readyHarness.source[0]!.source).toContain('query(loadTasks, "native-data-tasks")');
    expect(readyHarness.source[0]!.source).toContain('action(saveTask, "native-data-save")');
    // The cold module carries no server reference; the action's comes from the carrier.
    expect(JSON.stringify(readyHarness.publication)).not.toContain(
      readyHarness.artifact.operations.actions[0]!.serverReferenceId,
    );
  } finally {
    await harness?.close();
    await store.close();
  }
}

afterEach(() => {
  resetBootState();
  resetSingleInstanceForTests();
  resetErrorHalt();
  routerQuery.clear();
  flush();
  document.body.replaceChildren();
});

describe("T7A generated native Solid database wiring", () => {
  it("installs the committed post-transaction query through production boot", async () => {
    await proveCommittedInstall(createMemoryStore, "memory-commit");
  }, 120_000);

  it.each([
    { name: "keyFor(Date)", pick: "date", dated: true, text: false },
    { name: "keyFor(ISO text)", pick: "text", dated: false, text: true },
    { name: "query.key", pick: "family", dated: true, text: true },
    { name: "*", pick: "*", dated: true, text: true },
    { name: "empty", pick: "", dated: false, text: false },
    { name: "unmatched", pick: "invoices", dated: false, text: false },
    { name: "omitted", pick: undefined, dated: true, text: true },
  ] as const)(
    "revalidates exactly the typed reads a committed $name selection names",
    async ({ pick, dated, text }) => {
      const { dateKey, textKey, key } = await typedSelectionKeys();
      expect(dateKey.startsWith(`${key}~karst~`)).toBe(true);
      expect(textKey).toBe(`${key}[${JSON.stringify(new Date(0).toISOString())}]`);
      const selection =
        pick === "date" ? dateKey : pick === "text" ? textKey : pick === "family" ? key : pick;
      const harness = await bootTypedSelection(selection);
      try {
        // The compiled client and the host derive one key per argument.
        expect(harness.clientKeys).toEqual([dateKey, textKey]);
        expect([...harness.gets].sort()).toEqual([dateKey, textKey].sort());
        harness.gets.length = 0;
        await expect(harness.runAction()).resolves.toBe(true);
        flush();
        const selected = [dated ? dateKey : undefined, text ? textKey : undefined]
          .filter((entry): entry is string => entry !== undefined)
          .sort();
        // Server collection matches what the client revalidates.
        expect(harness.collected).toEqual([selected]);
        expect(selected).toEqual(
          [dateKey, textKey].filter(revalidateSelectionMatcher(selection)).sort(),
        );
        await vi.waitFor(() =>
          expect(harness.text()).toEqual([
            dated ? "date:after" : "date:initial",
            text ? "string:after" : "string:initial",
          ]),
        );
        // Selected reads adopt flight data; excluded reads keep their cache and run no query.
        expect(harness.gets).toEqual([]);
      } finally {
        harness.close();
      }
    },
    120_000,
  );

  it.each([
    { name: "keyFor(Date)", pick: "date", refetched: ["date"] },
    { name: "*", pick: "*", refetched: ["date", "text"] },
    { name: "empty", pick: "", refetched: [] },
    { name: "omitted", pick: undefined, refetched: [] },
    // No Router action(): no single-flight adapter is installed, yet the selection still applies.
    { name: "keyFor(Date) without action()", pick: "date", refetched: ["date"], withAction: false },
  ] as const)(
    "routes a direct response's $name selection to ordinary Router revalidation",
    async (row) => {
      const { pick, refetched } = row;
      const { dateKey, textKey } = await typedSelectionKeys();
      const selection = pick === "date" ? dateKey : pick;
      const harness = await bootTypedSelection(selection, !("withAction" in row) || row.withAction);
      try {
        harness.gets.length = 0;
        await expect(harness.runDirect()).resolves.toBe(true);
        flush();
        const reads: readonly string[] = refetched;
        const expected = reads.map((entry) => (entry === "date" ? dateKey : textKey)).sort();
        await vi.waitFor(() => expect([...harness.gets].sort()).toEqual(expected));
        await vi.waitFor(() =>
          expect(harness.text()).toEqual([
            reads.includes("date") ? "date:after" : "date:initial",
            reads.includes("text") ? "string:after" : "string:initial",
          ]),
        );
        expect(harness.collected).toEqual([]);
      } finally {
        harness.close();
      }
    },
    120_000,
  );

  it("does not publish a vehicle-independent provisional write that rolls back", async () => {
    const store = await createMemoryStore();
    const harness = await createGeneratedNativeHarness(store, "memory-rollback", {
      abortValue: "aborted",
    });
    try {
      await expect(harness.invoke("aborted")).rejects.toBeDefined();
      expect(harness.postCount()).toBe(1);
      expect(await store.read()).toEqual(["initial"]);
      expect(harness.host.textContent).not.toContain("aborted");
    } finally {
      await harness.close();
      await store.close();
    }
  }, 120_000);

  it("refuses a generated active-key roster omission before database dispatch", async () => {
    const store = await createMemoryStore();
    const harness = await createGeneratedNativeHarness(store, "missing-roster");
    try {
      expect(() =>
        deriveNativeSingleFlightPublication({
          artifact: harness.artifact,
          activeKeyDelivery: Object.freeze({ revision: 1, reads: Object.freeze([]) }),
          routerSlot: harness.publication.routerSlot,
        }),
      ).toThrowError(expect.objectContaining({ reason: "roster-disagreement" }));
      expect(harness.postCount()).toBe(0);
      expect(await store.read()).toEqual(["initial"]);
    } finally {
      await harness.close();
      await store.close();
    }
  }, 120_000);
});
