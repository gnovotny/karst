/**
 * Deploy's facts from one accepted revision's normal form: its file pages (route groups, nested
 * layouts, a catch-all), the modules holding server functions (an inline one included), and its
 * `"use transaction"` functions.
 */
import { normalizeProjectModules } from "@karst/nf-transform";
import { encodeRetainedNfModule } from "@karst/nf-core/retained-module";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import {
  acceptedFileRoutePagesV1,
  acceptedServerFunctionModulesV1,
  acceptedTransactionSitesV1,
} from "../src/accepted-deploy-facts";
import { normalizeOptionsForDerive } from "../src/project-derive";

const ROUTING = { directory: "src/routes", pages: "files" } as const;
const SOURCES = [
  {
    path: "src/routes/index.tsx",
    source: `export default function Home() { return <main>Home</main>; }`,
  },
  {
    path: "src/routes/(app).tsx",
    source: `export default function AppLayout(props: { children?: any }) { return <section>{props.children}</section>; }`,
  },
  {
    path: "src/routes/(app)/docs.tsx",
    source: `export default function DocsLayout(props: { children?: any }) { return <div>{props.children}</div>; }`,
  },
  {
    path: "src/routes/(app)/docs/[slug].tsx",
    source: `import { find } from "karst/db";
export default function Doc() {
  return <button onClick={async () => (async () => { "use server"; return (await find({ collection: "note" })).length; })()}>count</button>;
}`,
  },
  {
    path: "src/routes/(app)/docs/[...rest].tsx",
    source: `export default function Rest() { return <p>rest</p>; }`,
  },
  {
    path: "src/notes.ts",
    source: `import { create } from "karst/db";
export async function save(title: string) {
  "use server";
  "use transaction";
  await create({ collection: "note", data: { title } });
}`,
  },
];

describe("Deploy's accepted-revision facts", () => {
  test("pages, server modules and transaction sites of a derived project", async () => {
    const project = await normalizeProjectModules(SOURCES, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive(),
    });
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
    } as never;
    expect(
      acceptedFileRoutePagesV1(normalized, ROUTING).map((page) => [
        page.file,
        page.manifestPath,
        page.id,
        page.path,
        page.parent,
      ]),
    ).toEqual([
      ["src/routes/index.tsx", "/", "/", "/", null],
      ["src/routes/(app).tsx", "/(app)", "/(app)", "/", null],
      ["src/routes/(app)/docs.tsx", "/(app)/docs", "/docs", "/docs", "src/routes/(app).tsx"],
      [
        "src/routes/(app)/docs/[...rest].tsx",
        "/(app)/docs/*rest",
        "/*rest",
        "/*rest",
        "src/routes/(app)/docs.tsx",
      ],
      [
        "src/routes/(app)/docs/[slug].tsx",
        "/(app)/docs/:slug",
        "/:slug",
        "/:slug",
        "src/routes/(app)/docs.tsx",
      ],
    ]);
    expect(acceptedServerFunctionModulesV1(normalized)).toEqual([
      "src/notes.ts",
      "src/routes/(app)/docs/[slug].tsx",
    ]);
    expect(acceptedTransactionSitesV1(normalized)).toEqual([
      { file: "src/notes.ts", name: "save" },
    ]);
  }, 120_000);
});
