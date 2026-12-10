/**
 * Owner outputs across a successor: the current client entry is rechecked
 * without promoting a default outside the entry module, the affected owner pass emits the same
 * client output as a cold preparation (route entry rename, native query and action uses, an import
 * retarget), and an operation's version follows what it reaches across modules.
 */
import { describe, expect, test } from "vitest";
import { canonicalBytewiseCompare } from "@karst/crypto";
import type { FinalProjectHeadRefV2 } from "@karst/atlas";

import {
  clientRevisionClaimPartitionV1,
  materializeClientRevisionClaimOwnerV1,
} from "../src/client-revision.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import {
  currentClientEntrySelectionV1,
  currentOwnerCompilerFactsV1,
} from "../src/project-revision-preparer-join.js";
import {
  affectedExecutionOwnersFor,
  context,
  E,
  executionOwnersFor,
  projectSource,
  t3jProjectSource,
} from "./project-preparation-fixture.js";

type ProjectSourceV1 = Parameters<typeof deriveColdProjectFacts>[0]["source"];

async function facts(source: ProjectSourceV1, changedSourcePaths: readonly string[]) {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source,
        assets: Object.freeze({ revision: 1 as const, assets: Object.freeze([]) }),
        derivationContext: context(1),
        changedSourcePaths,
        changedAssetPaths: [],
      },
      new AbortController().signal,
    )
  ).facts;
}

/** One fixed head per project revision, so warm and cold owners compile against equal rosters. */
function rosterHead(projectId: FinalProjectHeadRefV2["projectId"]): FinalProjectHeadRefV2 {
  return Object.freeze({
    sessionId: "client-entry-transition",
    walEpoch: "client-entry-transition-v1",
    seq: 0,
    projectId,
  });
}

/** The warm successor of `prior` for `next`, and the cold owners of `next`, against one roster head. */
async function warmAndCold(
  prior: Awaited<ReturnType<typeof facts>>,
  priorOwners: Awaited<ReturnType<typeof executionOwnersFor>>,
  next: Awaited<ReturnType<typeof facts>>,
  affectedPaths: readonly string[],
  observe: Parameters<typeof affectedExecutionOwnersFor>[0]["observe"] = () => {},
) {
  const head = rosterHead(next.normalized.revision.normalizedProjectRevisionId);
  const entry = currentClientEntrySelectionV1(
    prior,
    next,
    affectedPaths,
    priorOwners.client,
    () => {},
  );
  const attempt = await affectedExecutionOwnersFor(
    {
      beforeFacts: prior,
      before: priorOwners,
      prospective: next,
      affectedPaths: entry.affectedPaths,
      currentEntryChanged: entry.changed,
      currentCompilerFacts: currentOwnerCompilerFactsV1(
        next,
        entry.affectedPaths,
        entry.entry,
        (path) => observe({ kind: "producer-index-read", path }),
      ),
      observe,
    },
    { authoredSiteHead: head },
  );
  if (attempt.kind !== "prepared") throw new Error(attempt.kind);
  const cold = await executionOwnersFor(next, { authoredSiteHead: head });
  return { warm: attempt.owners, cold };
}

/** The warm client owner's partition at `path` and emitted module equal the cold owner's. */
async function expectClientParity(
  warm: Awaited<ReturnType<typeof executionOwnersFor>>,
  cold: Awaited<ReturnType<typeof executionOwnersFor>>,
  path: string,
) {
  const warmPartition = clientRevisionClaimPartitionV1(warm.client, path);
  const coldPartition = clientRevisionClaimPartitionV1(cold.client, path);
  expect(warmPartition?.authorityId).toBe(coldPartition?.authorityId);
  expect(warmPartition?.authorityBytes).toEqual(coldPartition?.authorityBytes);
  expect(warm.client.artifactAuthorityId).toBe(cold.client.artifactAuthorityId);
  const warmEmitted = await materializeClientRevisionClaimOwnerV1(warm.client);
  const coldEmitted = await materializeClientRevisionClaimOwnerV1(cold.client);
  expect(warmEmitted.hash).toBe(coldEmitted.hash);
  expect(warmEmitted.bytes).toEqual(coldEmitted.bytes);
  return { partition: warmPartition, emitted: new TextDecoder().decode(warmEmitted.bytes) };
}

describe("project owner transition", () => {
  test("rechecks changed entry candidates without promoting a default outside the entry module", async () => {
    const base = t3jProjectSource();
    const entrySource = Object.freeze({
      ...base,
      files: Object.freeze(
        base.files.map((file) =>
          file.path !== "app/main.tsx"
            ? file
            : Object.freeze({
                ...file,
                bytes: E.encode(
                  new TextDecoder()
                    .decode(file.bytes)
                    .replace(/^export async function [qa].*\n/gmu, ""),
                ),
              }),
        ),
      ),
    });
    const project = (other: string) =>
      Object.freeze({
        revision: 1 as const,
        files: Object.freeze(
          [
            ...entrySource.files,
            Object.freeze({
              path: "app/entry-candidate.tsx",
              kind: "module" as const,
              bytes: E.encode(other),
            }),
          ].sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
        ),
      });
    const changed = ["app/entry-candidate.tsx"];
    const before = await facts(
      project("export function Next() { return <aside>one</aside>; }\n"),
      changed,
    );
    const bodyChanged = await facts(
      project("export function Next() { return <aside>two</aside>; }\n"),
      changed,
    );
    const defaultChanged = await facts(
      project("export default function Next() { return <aside>two</aside>; }\n"),
      changed,
    );
    const beforeOwners = await executionOwnersFor(before);
    const bodyReads: string[] = [];
    expect(
      currentClientEntrySelectionV1(before, bodyChanged, changed, beforeOwners.client, (path) =>
        bodyReads.push(path),
      ),
    ).toEqual({
      entry: "app/main.tsx#App",
      affectedPaths: ["app/entry-candidate.tsx"],
      changed: false,
    });
    expect(new Set(bodyReads)).toEqual(new Set(["app/entry-candidate.tsx"]));

    const selectionReads: string[] = [];
    const selected = currentClientEntrySelectionV1(
      before,
      defaultChanged,
      changed,
      beforeOwners.client,
      (path) => selectionReads.push(path),
    );
    expect(selected).toEqual({
      entry: "app/main.tsx#App",
      affectedPaths: ["app/entry-candidate.tsx"],
      changed: false,
    });
    expect(new Set(selectionReads)).toEqual(
      new Set(defaultChanged.derived.files.map((file) => file.path)),
    );
    const transitioned = await affectedExecutionOwnersFor({
      beforeFacts: before,
      before: beforeOwners,
      prospective: defaultChanged,
      affectedPaths: selected.affectedPaths,
      currentEntryChanged: selected.changed,
      currentCompilerFacts: currentOwnerCompilerFactsV1(
        defaultChanged,
        selected.affectedPaths,
        selected.entry,
        () => {},
      ),
      observe() {},
    });
    if (transitioned.kind !== "prepared") throw new Error(transitioned.kind);
    expect(transitioned.owners.client.entryPath).toBe("app/main.tsx");
  }, 120_000);

  test("retains and renames an explicit route entry through current owner compilation", async () => {
    const source = (privateValue: number, routeName: "App" | "NextApp") =>
      Object.freeze({
        revision: 1 as const,
        files: Object.freeze(
          [
            Object.freeze({
              path: "app/main.tsx",
              kind: "module" as const,
              bytes: E.encode(
                [
                  'import { createRouter } from "@solidjs/router";',
                  'import "./styles.css";',
                  `function privateBody(): number { return ${privateValue}; }`,
                  "export function Root(){ return <main>root</main>; }",
                  "export function Child(){ return <aside>child</aside>; }",
                  "const Router = createRouter({ routes: [{",
                  '  path: "/", component: Root,',
                  '  children: [{ path: "child", component: Child }],',
                  "}] });",
                  `export default function ${routeName}() { return <Router>{(props) => props.children}</Router>; }`,
                  "",
                ].join("\n"),
              ),
            }),
            Object.freeze({
              path: "app/linked.ts",
              kind: "module" as const,
              bytes: E.encode("export function plain(){ return 7; }\n"),
            }),
            Object.freeze({
              path: "app/styles.css",
              kind: "stylesheet" as const,
              bytes: E.encode("main { display: block; }\n"),
            }),
          ].sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
        ),
      });
    const prior = await facts(source(1, "App"), ["app/main.tsx"]);
    const priorOwners = await executionOwnersFor(prior, {
      authoredSiteHead: rosterHead(prior.normalized.revision.normalizedProjectRevisionId),
    });
    expect(priorOwners.client.entryPath).toBe("app/main.tsx");

    for (const [privateValue, routeName, entryChanged] of [
      [2, "App", false],
      [1, "NextApp", true],
    ] as const) {
      const next = await facts(source(privateValue, routeName), ["app/main.tsx"]);
      const head = rosterHead(next.normalized.revision.normalizedProjectRevisionId);
      const selection = currentClientEntrySelectionV1(
        prior,
        next,
        ["app/main.tsx"],
        priorOwners.client,
        () => {},
      );
      expect(selection.entry).toBe(`app/main.tsx#${routeName}`);
      expect(selection.changed).toBe(entryChanged);
      const attempt = await affectedExecutionOwnersFor(
        {
          beforeFacts: prior,
          before: priorOwners,
          prospective: next,
          affectedPaths: selection.affectedPaths,
          currentEntryChanged: selection.changed,
          currentCompilerFacts: currentOwnerCompilerFactsV1(
            next,
            selection.affectedPaths,
            selection.entry,
            () => {},
          ),
          observe() {},
        },
        { authoredSiteHead: head },
      );
      if (attempt.kind !== "prepared") throw new Error(attempt.kind);
      const coldOwners = await executionOwnersFor(next, { authoredSiteHead: head });
      expect(attempt.owners.client.entryPath).toBe("app/main.tsx");
      expect(attempt.owners.client.entryPath).toBe(coldOwners.client.entryPath);
      expect(attempt.owners.client.entry).toBe(coldOwners.client.entry);
      expect(attempt.owners.client.artifactAuthorityId).toBe(coldOwners.client.artifactAuthorityId);
      expect(
        clientRevisionClaimPartitionV1(attempt.owners.client, "app/main.tsx")?.authorityBytes,
      ).toEqual(clientRevisionClaimPartitionV1(coldOwners.client, "app/main.tsx")?.authorityBytes);
      const warmEmitted = await materializeClientRevisionClaimOwnerV1(attempt.owners.client);
      const coldEmitted = await materializeClientRevisionClaimOwnerV1(coldOwners.client);
      expect(warmEmitted.hash).toBe(coldEmitted.hash);
      expect(warmEmitted.bytes).toEqual(coldEmitted.bytes);
    }
  }, 120_000);
  test("rebuilds current native query and action use rows for one warm owner", async () => {
    const data = [
      'import { action, query } from "@solidjs/router";',
      'export async function loadOne(): Promise<number> { "use server"; return 1; }',
      'export async function loadTwo(): Promise<number> { "use server"; return 2; }',
      'export async function saveOne(): Promise<number> { "use server"; return 3; }',
      'export async function saveTwo(): Promise<number> { "use server"; return 4; }',
      'export const q1 = query(loadOne, "q1");',
      'export const q2 = query(loadTwo, "q2");',
      "export const a1 = action(saveOne);",
      "export const a2 = action(saveTwo);",
      "",
    ].join("\n");
    const main = (queryName: "q1" | "q2" | null, actionName: "a1" | "a2" | null) =>
      [
        'import { createMemo } from "solid-js";',
        'import { useAction } from "@solidjs/router";',
        'import { q1, q2, a1, a2 } from "./data";',
        'import "./styles.css";',
        "export function App() {",
        ...(queryName === null ? [] : [`  const value = createMemo(() => ${queryName}());`]),
        ...(actionName === null ? [] : [`  const submit = useAction(${actionName});`]),
        ...(actionName === null ? [] : ["  submit();"]),
        `  return <div>${queryName === null ? "done" : "{value()}"}</div>;`,
        "}",
        "",
      ].join("\n");
    const source = (mainSource: string) =>
      Object.freeze({
        revision: 1 as const,
        files: Object.freeze([
          Object.freeze({ path: "app/data.ts", kind: "module" as const, bytes: E.encode(data) }),
          Object.freeze({
            path: "app/linked.ts",
            kind: "module" as const,
            bytes: E.encode("export function plain(){ return 7; }\n"),
          }),
          Object.freeze({
            path: "app/main.tsx",
            kind: "module" as const,
            bytes: E.encode(mainSource),
          }),
          Object.freeze({
            path: "app/styles.css",
            kind: "stylesheet" as const,
            bytes: E.encode("div { color: red; }\n"),
          }),
        ]),
      });
    const prior = await facts(source(main("q1", "a1")), ["app/main.tsx"]);
    const priorOwners = await executionOwnersFor(prior, {
      authoredSiteHead: rosterHead(prior.normalized.revision.normalizedProjectRevisionId),
    });
    for (const [currentMain, hasCurrentUses] of [
      [main("q2", "a2"), true],
      [main(null, null), false],
    ] as const) {
      const next = await facts(source(currentMain), ["app/main.tsx"]);
      const { warm, cold } = await warmAndCold(prior, priorOwners, next, ["app/main.tsx"]);
      const { partition, emitted } = await expectClientParity(warm, cold, "app/main.tsx");
      const reads = JSON.parse(new TextDecoder().decode(partition?.authorityBytes)) as {
        readonly managedQueryReads: readonly { readonly queryId: string }[];
      };
      if (hasCurrentUses) {
        const queryRows = cold.client.nativeSolidDataProjection?.census.queries ?? [];
        expect(reads.managedQueryReads.map((row) => row.queryId)).toEqual([
          queryRows.find((row) => row.routerKey === "q2")!.queryId,
        ]);
        expect(emitted).toMatch(/useAction\(a2\$/u);
        expect(emitted).not.toMatch(/useAction\(a1\$/u);
      } else {
        expect(emitted).not.toMatch(/_\$mq\$|useAction\(/u);
      }
    }
  }, 120_000);

  test("retargets one import while retaining unrelated generated owners", async () => {
    const source = (target: "left" | "right") =>
      Object.freeze({
        revision: 1 as const,
        files: Object.freeze(
          [
            ...projectSource().files,
            Object.freeze({
              path: "app/left.ts",
              kind: "module" as const,
              bytes: E.encode("export const left = 1;\n"),
            }),
            Object.freeze({
              path: "app/right.ts",
              kind: "module" as const,
              bytes: E.encode("export const right = 2;\n"),
            }),
            Object.freeze({
              path: "app/consumer.ts",
              kind: "module" as const,
              bytes: E.encode(
                `import { ${target} as selected } from "./${target}";\n` +
                  "export function readSelected(){ return selected; }\n",
              ),
            }),
          ].sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
        ),
      });
    const prior = await facts(source("left"), ["app/consumer.ts"]);
    const next = await facts(source("right"), ["app/consumer.ts"]);
    const priorOwners = await executionOwnersFor(prior, {
      authoredSiteHead: rosterHead(prior.normalized.revision.normalizedProjectRevisionId),
    });
    const events: { readonly kind: string; readonly path?: string }[] = [];
    const { warm, cold } = await warmAndCold(
      prior,
      priorOwners,
      next,
      ["app/consumer.ts"],
      (event) => events.push(event),
    );
    await expectClientParity(warm, cold, "app/consumer.ts");
    expect(
      events.filter((event) => event.kind === "producer-compile" || event.kind === "producer-emit"),
    ).toEqual([
      { kind: "producer-compile", path: "app/consumer.ts" },
      { kind: "producer-emit", path: "app/consumer.ts" },
    ]);
    expect(events.some((event) => event.kind === "complete-roster")).toBe(false);
  }, 120_000);

  test("an operation's version follows a helper two imports away and no sibling module", async () => {
    const source = (helper: number, saved: number) =>
      Object.freeze({
        revision: 1 as const,
        files: Object.freeze(
          [
            ...projectSource().files,
            ...[
              {
                path: "app/api.ts",
                source:
                  'import { middle } from "./middle";\n' +
                  'export async function load(): Promise<number> { "use server"; return middle(); }\n',
              },
              {
                path: "app/middle.ts",
                source:
                  'import { helper } from "./helper";\nexport function middle(){ return helper(); }\n',
              },
              { path: "app/helper.ts", source: `export function helper(){ return ${helper}; }\n` },
              {
                path: "app/sibling.ts",
                source: `export async function save(): Promise<number> { "use server"; return ${saved}; }\n`,
              },
              {
                path: "app/caller.tsx",
                source:
                  'import { load } from "./api";\nimport { save } from "./sibling";\n' +
                  "export function Caller(){ return <button onClick={() => { void load(); void save(); }}>load</button>; }\n",
              },
            ].map((file) =>
              Object.freeze({
                path: file.path,
                kind: "module" as const,
                bytes: E.encode(file.source),
              }),
            ),
          ].sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
        ),
      });
    const project = async (helper: number, saved: number, changed: string) => {
      const value = await facts(source(helper, saved), [changed]);
      const owners = await executionOwnersFor(value, {
        authoredSiteHead: rosterHead(value.normalized.revision.normalizedProjectRevisionId),
      });
      return { value, owners };
    };
    const moduleId = (snapshot: Awaited<ReturnType<typeof facts>>, path: string) =>
      snapshot.derived.files.find((file) => file.path === path)?.module.nf.id;
    const version = (owners: Awaited<ReturnType<typeof executionOwnersFor>>, callableId: string) =>
      owners.server.rows.find((row) => row.callableId === callableId)?.operationVersion;
    const before = await project(1, 5, "app/helper.ts");
    expect(version(before.owners, "app/api.ts#load")).toBeDefined();

    // The operation that reaches the edited helper gets a new version; its sibling does not.
    const helperEdit = await project(2, 5, "app/helper.ts");
    expect(moduleId(helperEdit.value, "app/api.ts")).toBe(moduleId(before.value, "app/api.ts"));
    expect(version(helperEdit.owners, "app/api.ts#load")).not.toBe(
      version(before.owners, "app/api.ts#load"),
    );
    expect(version(helperEdit.owners, "app/sibling.ts#save")).toBe(
      version(before.owners, "app/sibling.ts#save"),
    );

    // Another server module's body edit reaches neither the operation nor its module.
    const siblingEdit = await project(1, 6, "app/sibling.ts");
    expect(siblingEdit.value.impact.affectedPaths).not.toContain("app/api.ts");
    expect(version(siblingEdit.owners, "app/api.ts#load")).toBe(
      version(before.owners, "app/api.ts#load"),
    );
    expect(version(siblingEdit.owners, "app/sibling.ts#save")).not.toBe(
      version(before.owners, "app/sibling.ts#save"),
    );
  }, 180_000);
});
