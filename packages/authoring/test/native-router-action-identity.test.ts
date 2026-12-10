import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { normalizeProjectModules, type ProjectSource } from "@karst/nf-transform";
import {
  declarationLocalNames,
  moduleStatements,
  nodeAtPath,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { asReleaseImageId, nativeCallableKeyOf } from "@karst/atlas";
import type { EcosystemBundleBuilder } from "@karst/client-compiler/session-compile";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import { expect, test } from "vitest";
import {
  admitSelectedArtifactForServing,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  releaseImageIdOfArtifact,
} from "@karst/app-host";
import { buildAcceptedProjectArtifact } from "../src/accepted-artifact";
import { compileRevisionImage } from "../src/client-revision";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { deriveProject } from "../src/project-derive";
import { nativeDirectiveFunctionId } from "@karst/server-operation/query/native-identity";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture";

test.each([
  'async function echo(value: string): Promise<string> { "use server"; return value; }',
  'const echo = async (value: string): Promise<string> => { "use server"; return value; };',
])(
  "identical private action sources retain distinct callable identities: %s",
  async (declaration) => {
    const pins = {
      programId: "program:private-actions",
      activationId: "activation:private-actions",
    };
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: `import { action } from "@solidjs/router";\n${declaration}\nconst send = action(echo, "echo");\nexport function App() { return <div />; }`,
        },
        {
          path: "app/other.ts",
          source: `import { action } from "@solidjs/router";\n${declaration}\nconst send = action(echo, "other-echo");`,
        },
      ],
      { routing: undefined, artifactPins: pins },
    );
    // A `const` server arrow stays an arrow: an inline server function reached by name,
    // whose callable id is its occurrence's: the owner's own initializer, named by the owner
    // binding (`echo`) rather than its statement index.
    const modulePaths = ["app/main.tsx", "app/other.ts"];
    const expected = declaration.startsWith("async function")
      ? modulePaths.map((modulePath) => `${modulePath}#echo`)
      : modulePaths.map((modulePath) =>
          nativeDirectiveFunctionId({
            modulePath,
            ownerName: "echo",
            slot: "directive-function",
          }),
        );
    const callableIds = project.serverOperations!.map((row) => row.callableId);
    expect([...callableIds].sort()).toEqual([...expected].sort());
    expect(new Set(project.serverOperations!.map((row) => row.declarationId)).size).toBe(1);
    const references = project.nativeServerReferences!.references;
    expect(
      references.map((reference) => [reference.modulePath, reference.callableId]).sort(),
    ).toEqual(modulePaths.map((modulePath, at) => [modulePath, expected[at]]));
    expect(
      new Set(project.nativeRouterActions!.actions.map((action) => action.serverReferenceId)).size,
    ).toBe(2);
    const nativeSolidDataOperations = assembleNativeSolidDataOperations({
      operationReferences: project.nativeServerReferences!,
      queryReferences: project.nativeRouterQueryReferences!.serverReferences,
      queryCensus: project.nativeRouterQueries!,
      routerTree: deriveNativeRouterTreeFromWitness({
        witness: project.nativeSolidDataCompileWitness!,
        generatedRootEntrySlot: "app/main.tsx#App",
      }),
      routerActions: project.nativeRouterActions!,
    });
    const artifact = decodeAcceptedServerArtifact(
      encodeAcceptedServerArtifact(
        await buildAcceptedProjectArtifact({
          admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
          project,
          tenantId: "tenant-private-actions",
          coordinate: { kind: "module", carrierPath: "app/main.tsx" },
          nativeSolidDataOperations,
        }),
      ),
    );
    const selected = await admitSelectedArtifactForServing({
      artifact,
      authority: {
        releaseImageId: await releaseImageIdOfArtifact(artifact),
        artifactPins: pins,
        runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      },
    });
    expect([...selected.operationCatalog.keys()].sort()).toEqual([...callableIds].sort());
  },
);

const PINS = {
  programId: "program:action-identity",
  activationId: "activation:action-identity",
} as const;

let clientEcosystemBuilder: Promise<EcosystemBundleBuilder> | undefined;

/** Derive, assemble the native data artifact and compile the client of `sources`. */
async function derivedAssembledAndCompiled(sources: ProjectSource, entry: string) {
  const project = await deriveProject(sources, { routing: undefined, artifactPins: PINS });
  const admitted = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: entry,
    }),
    routerActions: project.nativeRouterActions!,
  });
  clientEcosystemBuilder ??= Promise.all([
    frozenClientLibraryFixture(),
    frozenEcosystemModuleFixture(),
  ]).then(([library, ecosystem]) => Object.assign(async () => ecosystem, { library }));
  const norm = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  let client = "";
  await compileRevisionImage({
    project: norm,
    projectId: "project-action-identity",
    preferredModule: entry.slice(0, entry.indexOf("#")),
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
    clientEcosystemBuilder: await clientEcosystemBuilder,
    ports: {
      publish: async (modules) => {
        client = modules.map((module) => new TextDecoder().decode(module.bytes)).join("\n");
        return { imageId: asReleaseImageId(`b3:${"9".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`) };
      },
    },
  });
  return { project, admitted, norm, client };
}

/** Each emitted stub's binding: an action stub binds through `._$target`, an operation stub directly. */
function stubBindings(client: string): Map<string, Record<string, string>> {
  return new Map(
    [
      ...client.matchAll(
        /^ {2}([\w$]+?)(?:\._\$target)? = \(function \(bind\) \{[\s\S]*?const op = bind\((\{.*\})\);/gm,
      ),
    ].map((match) => [match[1]!, JSON.parse(match[2]!) as Record<string, string>]),
  );
}

/** Every emitted `const <name> = action(<stub>, "<key>")`, with the component or module scope holding it. */
function emittedActions(client: string) {
  const owners = [
    ...client.matchAll(
      /function ([A-Za-z_]\w*)\$[0-9a-f]{32}\(|_\$define\("([^"#]+#<module-scope>)"/g,
    ),
  ];
  return [
    ...client.matchAll(/const ([A-Za-z_]\w*?)(?:\$[0-9a-f]{32})? = action\(([\w$]+), "([^"]+)"\)/g),
  ].map((match) => {
    const owner = owners.filter((candidate) => candidate.index < match.index).at(-1);
    return { name: match[1]!, source: match[2]!, key: match[3]!, owner: owner?.[1] ?? owner?.[2] };
  });
}

/**
 * Every action root's own declaration, located by its occurrence, names a stub bound to that
 * root's projection, and no two roots share a stub. Returns the emitted declarations in root order.
 */
function expectEachActionBoundToItsProjection({
  project,
  admitted,
  norm,
  client,
}: Awaited<ReturnType<typeof derivedAssembledAndCompiled>>) {
  const bindings = stubBindings(client);
  const emitted = emittedActions(client);
  const roots = project.nativeRouterActions!.roots;
  expect(emitted).toHaveLength(roots.length);
  const declared = roots.map((root) => {
    const at = root.declarationOccurrencePath.split(".").slice(1).map(Number);
    const file = norm.files.find((candidate) => candidate.path === root.modulePath)!;
    expect(nodeAtPath(file.nf, at)).toMatchObject({
      kind: "RouterServerActionDecl",
      id: root.declarationId,
    });
    const owner =
      at.length === 1
        ? `${root.modulePath}#<module-scope>`
        : declarationLocalNames(moduleStatements(file.nf)[at[0]!]!)[0]!;
    const [own, ...rest] = emitted.filter(
      (row) => row.owner === owner && row.name === root.exportName,
    );
    expect(rest).toEqual([]);
    expect(bindings.get(own!.source)).toEqual({
      actionProjectionId: root.actionProjectionId,
      declarationSiteId: root.declarationId,
      callableKey: callableKeyOfReferenceId(admitted, root.serverReferenceId),
    });
    return own!;
  });
  expect(new Set(declared.map((row) => row.source)).size).toBe(roots.length);
  return declared;
}

/** The source key compiled client code names the admitted server reference `serverReferenceId` by. */
function callableKeyOfReferenceId(
  admitted: Awaited<ReturnType<typeof derivedAssembledAndCompiled>>["admitted"],
  serverReferenceId: string,
): string {
  const reference = admitted.operations.serverReferences.find(
    (row) => row.serverReferenceId === serverReferenceId,
  );
  if (reference === undefined) throw new Error("server reference is not admitted");
  return nativeCallableKeyOf({ callableId: reference.callableId, transport: reference.transport });
}

/** The bindings of the plain operation stubs: a server function used outside an action. */
function operationBindings(client: string): Record<string, string>[] {
  return [...stubBindings(client).values()].filter((binding) => !("actionProjectionId" in binding));
}

const SHARED_SERVER_CONST = `export const save = async (value: string) => { "use server"; return "saved " + value; };\n`;
const SHARED_SERVER_FUNCTION = `export async function save(value: string): Promise<string> { "use server"; return "saved " + value; }\n`;

// One inline server function is one generated reference export, however many actions name it (#1133).
test("two actions in different files over one shared server const each bind their own stub", async () => {
  const actionModule = (name: string) =>
    `import { action } from "@solidjs/router";\nimport { save } from "./save";\nexport const ${name} = action(save, "${name}");\n`;
  const { project, admitted, norm, client } = await derivedAssembledAndCompiled(
    [
      { path: "src/save.ts", source: SHARED_SERVER_CONST },
      { path: "src/a.ts", source: actionModule("saveA") },
      { path: "src/b.ts", source: actionModule("saveB") },
      {
        path: "src/main.tsx",
        source: `import { save } from "./save";
import { saveA } from "./a";
import { saveB } from "./b";
export function App() { return <main><button onClick={() => saveA("a")}>a</button><button onClick={() => saveB("b")}>b</button><button onClick={() => save("c")}>c</button></main>; }
`,
      },
    ],
    "src/main.tsx#App",
  );
  const projection = project.nativeRouterActions!;
  const [reference, ...otherReferences] = admitted.operations.serverReferences;
  expect(otherReferences).toEqual([]);
  expect(reference).toMatchObject({ modulePath: "src/save.ts", transport: "operation" });
  expect(
    projection.roots
      .map((root) => [root.modulePath, root.sourceKind, root.serverReferenceId])
      .sort(),
  ).toEqual([
    ["src/a.ts", "inline", reference!.serverReferenceId],
    ["src/b.ts", "inline", reference!.serverReferenceId],
  ]);
  expect(projection.emission.filter((row) => row.kind === "server-reference")).toEqual([
    {
      kind: "server-reference",
      side: "server",
      modulePath: "src/save.ts",
      exportName: reference!.exportName,
      projectionId: reference!.serverReferenceId,
    },
  ]);
  expect(admitted.operations.actions).toHaveLength(2);
  expect(new Set(admitted.operations.actions.map((row) => row.actionProjectionId)).size).toBe(2);

  // Each module's action names its own action stub; the shared function keeps one plain stub.
  expectEachActionBoundToItsProjection({ project, admitted, norm, client });
  expect(operationBindings(client)).toEqual([
    { callableKey: callableKeyOfReferenceId(admitted, reference!.serverReferenceId) },
  ]);
  expect(client).not.toContain(reference!.serverReferenceId);
}, 120_000);

const componentActions = (keyA: string, keyB: string, moduleAction = ""): ProjectSource => [
  { path: "src/save.ts", source: SHARED_SERVER_FUNCTION },
  {
    path: "src/main.tsx",
    source: `import { action } from "@solidjs/router";
import { save } from "./save";
${moduleAction}export function A() { const saveNav = action(save, "${keyA}"); return <button onClick={() => saveNav("a")}>a</button>; }
export function B() { const saveNav = action(save, "${keyB}"); return <button onClick={() => saveNav("b")}>b</button>; }
export default function App() { return <main>{A()}{B()}${moduleAction === "" ? "" : `<button onClick={() => saveNav("top")}>top</button>`}</main>; }
`,
  },
];

// A declaration's content id does not locate it: the root, its projection, the client's roster
// check and the client's action stub follow the occurrence (#1132, #1134).
test("the same action declaration in two components of one module derives two actions", async () => {
  // Two declarations that differ: each component's action is bound to its own projection.
  const distinct = await derivedAssembledAndCompiled(
    componentActions("saveNavA", "saveNavB"),
    "src/main.tsx#App",
  );
  expect(
    expectEachActionBoundToItsProjection(distinct)
      .map((row) => row.key)
      .sort(),
  ).toEqual(["saveNavA", "saveNavB"]);

  const twins = await derivedAssembledAndCompiled(
    componentActions("saveNav", "saveNav"),
    "src/main.tsx#App",
  );
  const { project, admitted, norm } = twins;
  const roots = project.nativeRouterActions!.roots;
  const witness = project.nativeSolidDataCompileWitness!;
  expect(roots).toHaveLength(2);
  expect(new Set(roots.map((root) => root.declarationId)).size).toBe(1);
  expect(new Set(roots.map((root) => root.actionRootId)).size).toBe(2);
  expect(new Set(roots.map((root) => root.actionProjectionId)).size).toBe(2);
  expect(new Set(roots.map((root) => root.serverReferenceId)).size).toBe(1);
  // Each root names its own component's declaration, and that component's call is its only use.
  const main = norm.files.find((file) => file.path === "src/main.tsx")!;
  const owners = roots.map((root) => {
    const at = root.declarationOccurrencePath.split(".").slice(1).map(Number);
    expect(nodeAtPath(main.nf, at)).toMatchObject({
      kind: "RouterServerActionDecl",
      id: root.declarationId,
    });
    const uses = witness.actionUses.filter((use) => use.actionRootId === root.actionRootId);
    expect(uses.map((use) => use.kind)).toEqual(["call"]);
    const owner = declarationLocalNames(moduleStatements(main.nf)[at[0]!]!)[0]!;
    expect(uses[0]!.ownerSlot).toBe(`src/main.tsx#${owner}`);
    return owner;
  });
  expect([...owners].sort()).toEqual(["A", "B"]);
  expect(
    [...admitted.operations.actions].sort((left, right) =>
      left.actionProjectionId < right.actionProjectionId ? -1 : 1,
    ),
  ).toEqual(project.nativeRouterActions!.actions);
  expect(new Set(admitted.operations.actions.map((row) => row.declarationSiteId)).size).toBe(1);
  // The twins share one declaration site and one source; each is still bound to its own projection.
  expectEachActionBoundToItsProjection(twins);
  expect(operationBindings(twins.client)).toEqual([
    { callableKey: callableKeyOfReferenceId(twins.admitted, roots[0]!.serverReferenceId) },
  ]);
}, 120_000);

test.each([
  ["saveNav", "saveNavB"],
  ["saveNav", "saveNav"],
])(
  "a module action and the same declaration inside a component keep their own projections: %s, %s",
  async (keyA, keyB) => {
    const compiled = await derivedAssembledAndCompiled(
      componentActions(keyA, keyB, `const saveNav = action(save, "saveNav");\n`),
      "src/main.tsx#App",
    );
    const roots = compiled.project.nativeRouterActions!.roots;
    expect(roots).toHaveLength(3);
    expect(new Set(roots.map((root) => root.actionProjectionId)).size).toBe(3);
    expect(new Set(roots.map((root) => root.declarationId)).size).toBe(keyB === "saveNav" ? 1 : 2);
    const declared = expectEachActionBoundToItsProjection(compiled);
    expect(declared.map((row) => row.owner).sort()).toEqual([
      "A",
      "B",
      "src/main.tsx#<module-scope>",
    ]);
  },
  120_000,
);

const INLINE_SHARED_SOURCE = `export const save = async (v: string) => { "use server"; return v; };\n`;

// The source file's own action and another file's action of the same name are two projections
// over one reference. Root order follows a hash, so the keys vary it (#1134).
test.each(["k0", "k1", "k2", "k3", "k4", "k5"])(
  "an inline source shared with a same-named action in another file compiles under key %s",
  async (key) => {
    const compiled = await derivedAssembledAndCompiled(
      [
        {
          path: "src/save.ts",
          source: `import { action } from "@solidjs/router";
${INLINE_SHARED_SOURCE}export const saveNav = action(save, "home");
`,
        },
        {
          path: "src/zb.ts",
          source: `import { action } from "@solidjs/router";
import { save } from "./save";
export const saveNav = action(save, "${key}");
`,
        },
        {
          path: "src/main.tsx",
          source: `import { save, saveNav as home } from "./save";
import { saveNav as other } from "./zb";
export default function App() { return <main><button onClick={() => home("a")}>a</button><button onClick={() => other("b")}>b</button><button onClick={() => save("c")}>c</button></main>; }
`,
        },
      ],
      "src/main.tsx#App",
    );
    const [reference, ...otherReferences] = compiled.admitted.operations.serverReferences;
    expect(otherReferences).toEqual([]);
    expect(
      compiled.project
        .nativeRouterActions!.roots.map((root) => [root.modulePath, root.exportName])
        .sort(),
    ).toEqual([
      ["src/save.ts", "saveNav"],
      ["src/zb.ts", "saveNav"],
    ]);
    const declared = expectEachActionBoundToItsProjection(compiled);
    expect(declared.map((row) => [row.owner, row.key]).sort()).toEqual([
      ["src/save.ts#<module-scope>", "home"],
      ["src/zb.ts#<module-scope>", key],
    ]);
    expect(operationBindings(compiled.client)).toEqual([
      { callableKey: callableKeyOfReferenceId(compiled.admitted, reference!.serverReferenceId) },
    ]);
  },
  120_000,
);

test.each(["saveNav", "k1", "k2", "k3"])(
  "a module action and its component twin over a same-module inline source compile under key %s",
  async (key) => {
    const compiled = await derivedAssembledAndCompiled(
      [
        {
          path: "src/main.tsx",
          source: `import { action } from "@solidjs/router";
const save = async (v: string) => { "use server"; return v; };
const saveNav = action(save, "${key}");
export function A() { const saveNav = action(save, "${key}"); return <button onClick={() => saveNav("a")}>a</button>; }
export default function App() { return <main>{A()}<button onClick={() => saveNav("top")}>top</button></main>; }
`,
        },
      ],
      "src/main.tsx#App",
    );
    const roots = compiled.project.nativeRouterActions!.roots;
    expect(roots).toHaveLength(2);
    expect(new Set(roots.map((root) => root.declarationId)).size).toBe(1);
    expect(new Set(roots.map((root) => root.serverReferenceId)).size).toBe(1);
    expect(compiled.admitted.operations.serverReferences).toHaveLength(1);
    const declared = expectEachActionBoundToItsProjection(compiled);
    expect(declared.map((row) => row.owner).sort()).toEqual(["A", "src/main.tsx#<module-scope>"]);
  },
  120_000,
);

const LITERAL_SOURCE = `async (v: string) => { "use server"; return "x" + v; }`;
const literalComponent = (name: string, key: string): string =>
  `export function ${name}() { const saveNav = action(${LITERAL_SOURCE}, "${key}"); return <button onClick={() => saveNav("${name}")}>${name}</button>; }\n`;

// Two literal sources with one content id are two server functions: the daemon mints a reference
// per occurrence, and the client binds each action to the reference of its own literal (#1134).
test.each([
  [
    "two components, different keys",
    `${literalComponent("Left", "left")}${literalComponent("Right", "right")}`,
    ["Left", "Right"],
  ],
  [
    "two components, one key",
    `${literalComponent("Left", "same")}${literalComponent("Right", "same")}`,
    ["Left", "Right"],
  ],
  [
    "a module statement and a component, different keys",
    `const saveNav = action(${LITERAL_SOURCE}, "top");\n${literalComponent("Left", "left")}`,
    ["Left", "src/main.tsx#<module-scope>"],
  ],
  [
    "a module statement and a component, one key",
    `const saveNav = action(${LITERAL_SOURCE}, "same");\n${literalComponent("Left", "same")}`,
    ["Left", "src/main.tsx#<module-scope>"],
  ],
])(
  "identical literal inline sources in one module are two server functions: %s",
  async (_name, body, owners) => {
    const compiled = await derivedAssembledAndCompiled(
      [
        {
          path: "src/main.tsx",
          source: `import { action } from "@solidjs/router";
${body}export default function App() { return <main>${body.includes("function Right") ? "{Left()}{Right()}" : `{Left()}<button onClick={() => saveNav("top")}>top</button>`}</main>; }
`,
        },
      ],
      "src/main.tsx#App",
    );
    const { project, admitted } = compiled;
    const roots = project.nativeRouterActions!.roots;
    expect(roots).toHaveLength(2);
    expect(roots.map((root) => root.sourceKind)).toEqual(["inline", "inline"]);
    expect(new Set(roots.map((root) => root.sourceDeclarationId)).size).toBe(1);
    expect(new Set(roots.map((root) => root.serverReferenceId)).size).toBe(2);
    // Each reference is its own callable over that one body.
    const references = admitted.operations.serverReferences;
    expect(references.map((reference) => reference.serverReferenceId).sort()).toEqual(
      roots.map((root) => root.serverReferenceId).sort(),
    );
    expect(new Set(references.map((reference) => reference.callableId)).size).toBe(2);
    expect(
      project.serverOperations!.map((row) => [row.callableId, row.declarationId]).sort(),
    ).toEqual(
      references.map((reference) => [reference.callableId, roots[0]!.sourceDeclarationId]).sort(),
    );
    expect(
      project
        .nativeRouterActions!.emission.filter((row) => row.kind === "server-reference")
        .map((row) => row.projectionId)
        .sort(),
    ).toEqual(references.map((reference) => reference.serverReferenceId).sort());
    const declared = expectEachActionBoundToItsProjection(compiled);
    expect(declared.map((row) => row.owner).sort()).toEqual(owners);
    // A literal source has no binding of its own, and its body never reaches the client.
    expect(operationBindings(compiled.client)).toEqual([]);
    expect(compiled.client).not.toContain(`"use server"`);
  },
  120_000,
);
