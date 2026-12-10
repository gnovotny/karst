/**
 * Record routes through the daemon producer: a gated route's literal `info.record` reaches
 * the image's native Router rows, and `nativeRecordRoutesV1` reads every record route per
 * collection in route order with its full (nested) path.
 */
import { normalizeProjectModules } from "@karst/nf-transform";
import { encodeRetainedNfModule } from "@karst/nf-core/retained-module";
import {
  nativeListRoutesV1,
  nativeRecordRoutesV1,
  nativeSolidDataOperationsOf,
  type NativeRouterOutput,
} from "@karst/atlas";
import { describe, expect, test } from "vitest";

import { acceptedRecordRoutesV1 } from "../src/accepted-record-routes";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { deriveProject, normalizeOptionsForDerive } from "../src/project-derive";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const PAGES = `export function Home() { return <main>Home</main>; }
    export function Person() { return <main>Person</main>; }
    export function Staff() { return <main>Staff</main>; }
    export function Org() { return <main>Org</main>; }`;

async function routerOf(routes: string): Promise<NativeRouterOutput> {
  const source = `import { createRouter } from "@solidjs/router";
    ${PAGES}
    const Router = createRouter({ routes: [${routes}] });
    export default function App() { return <Router>{(props) => props.children}</Router>; }`;
  return (await derivedRouter([{ path: "app/main.tsx", source }])).router;
}

async function derivedRouter(
  sources: readonly { readonly path: string; readonly source: string }[],
) {
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(),
  });
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: "records", activationId: "records" },
  });
  const input = await admittedNativeClientInput({
    project,
    projectId: "records",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "records",
      walEpoch: "e",
      seq: 0,
      projectId: `npr2_b3:${"a".repeat(32)}`,
    }),
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions,
  });
  return { project, router: nativeSolidDataOperationsOf(input.nativeSolidDataOperations!).router };
}

const HOME = `{ path: "/", component: Home }`;
const NESTED = `{ path: "/people", children: [{ path: "/:id", component: Person, info: { record: "people" } }] }`;
const STAFF = `{ path: "/staff/:id", component: Staff, info: { record: "people" } }`;
const ORG = `{ path: "/orgs/:id", component: Org, info: { record: "orgs", title: "Org" } }`;

describe("record routes through the daemon producer", () => {
  test("native rows carry info.record; each collection lists its record routes in route order with nested full paths", async () => {
    const router = await routerOf([HOME, NESTED, STAFF, ORG].join(", "));
    const recorded = router.routes.filter((row) => row.record !== undefined);
    // Rows are in canonical order; the lookup reads the tree's child order.
    expect(recorded.map((row) => [row.pathContract, row.record]).sort()).toEqual([
      ["/:id", "people"],
      ["/orgs/:id", "orgs"],
      ["/staff/:id", "people"],
    ]);
    expect(router.routes.find((row) => row.pathContract === "/")?.record).toBeUndefined();
    expect([...nativeRecordRoutesV1(router)]).toEqual([
      ["people", ["/people/:id", "/staff/:id"]],
      ["orgs", ["/orgs/:id"]],
    ]);
  }, 120_000);

  test("native rows carry a literal info.list of a leaf page; each collection lists its list routes without parameters in route order", async () => {
    const lists = [
      `{ path: "/orgs/:org/people", component: Staff, info: { list: "people" } }`,
      `{ path: "/directory", children: [{ path: "/people", component: Person, info: { list: "people" } }] }`,
      `{ path: "/all-people", component: Person, info: { list: "people" } }`,
      `{ path: "/orgs", component: Org, info: { list: "orgs", title: "Orgs" } }`,
      `{ path: "/teams", component: Org, info: { list: 42 } }`,
      // A layout with a component and a parent without one are no list pages.
      `{ path: "/library", component: Org, info: { list: "books" }, children: [{ path: "/a", component: Person }] }`,
      `{ path: "/shelf", info: { list: "books" }, children: [{ path: "/b", component: Person }] }`,
    ];
    const router = await routerOf([HOME, ...lists].join(", "));
    expect(
      router.routes
        .filter((row) => row.list !== undefined)
        .map((row) => [row.pathContract, row.list])
        .sort(),
    ).toEqual([
      ["/all-people", "people"],
      ["/orgs", "orgs"],
      ["/orgs/:org/people", "people"],
      ["/people", "people"],
    ]);
    // The parameterised list route is no one page; the nested one comes first in route order.
    expect([...nativeListRoutesV1(router)]).toEqual([
      ["people", ["/directory/people", "/all-people"]],
      ["orgs", ["/orgs"]],
    ]);
    expect(nativeRecordRoutesV1(router).size).toBe(0);
  }, 120_000);

  test("a layout and its index child declaring one collection at one full path list it once", async () => {
    const router = await routerOf(
      [
        HOME,
        `{ path: "/people/:id", component: Person, info: { record: "people" },
      children: [{ path: "/", component: Staff, info: { record: "people" } }] }`,
      ].join(", "),
    );
    expect(router.routes.filter((row) => row.record === "people")).toHaveLength(2);
    expect([...nativeRecordRoutesV1(router)]).toEqual([["people", ["/people/:id"]]]);
  }, 120_000);

  test("route order orders the record routes of one collection", async () => {
    const router = await routerOf([HOME, STAFF, NESTED].join(", "));
    expect([...nativeRecordRoutesV1(router)]).toEqual([["people", ["/staff/:id", "/people/:id"]]]);
  }, 120_000);

  test("native eject's accepted-source lookup equals the producer's when route roots span modules", async () => {
    // The one route array names route objects declared in other modules.
    const { project, router } = await derivedRouter([
      {
        path: "app/z-routes.tsx",
        source: `import { createRouter } from "@solidjs/router";
    import { Home, Person } from "./pages";
    import { staff, org } from "./a-routes";
    export const Router = createRouter({ routes: [${HOME}, ${NESTED}, staff, org] });`,
      },
      {
        path: "app/main.tsx",
        source: `import { Router } from "./z-routes";
    export default function App() { return <Router>{(props) => props.children}</Router>; }`,
      },
      { path: "app/pages.tsx", source: PAGES },
      {
        path: "app/a-routes.tsx",
        source: `import { Staff, Org } from "./pages";
    export const staff = ${STAFF};
    export const org = ${ORG};`,
      },
    ]);
    const normalized = {
      material: project.files.map((file) => ({
        kind: "module",
        id: file.nf.id,
        bytes: encodeRetainedNfModule(file.nf),
      })),
      nodes: project.files.map((file) => ({
        kind: "leaf",
        value: { kind: "module", path: file.path, nfId: file.nf.id },
      })),
    };
    // `orgs` is read from a route object of another module.
    const produced = nativeRecordRoutesV1(router);
    expect([...produced]).toEqual([
      ["people", ["/people/:id", "/staff/:id"]],
      ["orgs", ["/orgs/:id"]],
    ]);
    expect([...acceptedRecordRoutesV1(normalized as never, undefined).records]).toEqual([
      ...produced,
    ]);
  }, 120_000);
});
