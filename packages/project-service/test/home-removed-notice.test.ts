import { describe, expect, it } from "vitest";

import { homeRemovedMessageV1, homeRemovedNoticeV1 } from "../src/home-removed-notice.js";
import { fileRoutePagesOf } from "./file-route-project-fixture.js";
import { fixtureSnapshotV1 } from "./helpers/source-target-snapshot.js";

// The 2026-11-27 tool-library trial: `withReadOnlyPage: false` took / from the CRUD's read-only
// page, and its list page stayed at /tools.
const TOOLS = { path: "/tools", assembly: "a:tools", part: "main" };
const LOANS = { path: "/loans", assembly: "a:loans", part: "main" };
const move = (assembly: string) =>
  JSON.stringify({
    operations: [
      {
        kind: "assembly.update",
        id: assembly,
        changes: { placements: { main: { kind: "route", routePath: "/" } } },
      },
    ],
  });
const SAVED =
  "Saved. This save removed the page at /, so / now shows no page: the app answers it with its not-found page.";
/** The one source_edit that writes / by hand, linking `link`. */
const write = (link: string) =>
  'send source_edit {"files":[{"kind":"write","path":"src/routes/index.tsx","source":"export default function Home() {\\n  return <main>…</main>;\\n}\\n"}]}, ' +
  `with what the request's home page shows in place of … and a link to each other page it needs, such as <a href="${link}">…</a>`;
const CHECK =
  'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows the page you placed there. Check that / links to the other pages the request needs.';
const MOVED_CHECK =
  'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows the moved list or what you wrote there. Check that links starting at / reach every other page the request needs.';

describe("KST_HOME_PAGE_REMOVED message", () => {
  it("leads with the move of the page that shows the home page's records and says it ends the page's old URL", () => {
    expect(
      homeRemovedMessageV1({ file: "src/routes/index.tsx", pages: [TOOLS] }).split("\n"),
    ).toEqual([
      SAVED,
      "If /tools shows what the request's home page (/) shows and the request does not give the URL /tools, send the update below exactly as printed, as one application_write. It moves /tools to /, so /tools stops serving; the collection's records and the assembly's other pages stay.",
      `Only if not, do this instead: ${write("/tools")}; /tools then keeps its URL.`,
      "For /tools:",
      move("a:tools"),
      MOVED_CHECK,
    ]);
  });

  it("with several pages, finds the home page's match first and prints one move each", () => {
    expect(
      homeRemovedMessageV1({ file: "src/routes/index.tsx", pages: [TOOLS, LOANS] }).split("\n"),
    ).toEqual([
      SAVED,
      "Find the page among /tools and /loans that shows what the request's home page (/) shows and whose URL the request does not give, and send the update printed for that page, exactly as printed, as one application_write; send only that one, since / holds one page. It moves that page to /, so its old path stops serving; the collection's records and the assembly's other pages stay.",
      `Only if no page fits that, do this instead: ${write("/tools")}; every page then keeps its URL.`,
      "For /tools:",
      move("a:tools"),
      "For /loans:",
      move("a:loans"),
      MOVED_CHECK,
    ]);
  });

  it("with no movable page names only the page to add: the file's write, or a route.create", () => {
    expect(homeRemovedMessageV1({ file: "src/routes/index.tsx", pages: [] }).split("\n")).toEqual([
      SAVED,
      `S${write("/x").slice(1).replace(', such as <a href="/x">…</a>', "")}.`,
      CHECK,
    ]);
    expect(homeRemovedMessageV1({ pages: [] }).split("\n")).toEqual([
      SAVED,
      'Create a route for / with application_write {"kind":"route.create","path":"/","component":{"kind":"component","path":"<page module>","name":"<component>"}} whose component shows what the request\'s home page shows and links the other pages it needs.',
      CHECK,
    ]);
  });

  // `/`'s file can outlive its page: a source_edit that drops its default export, or a part
  // turned off that leaves other code in it. A whole-file write would discard that code.
  it("when /'s file still exists, asks for an edit of it that adds the page, not a whole-file write", async () => {
    const saved = async (home: string | undefined) => {
      const files = [
        {
          path: "src/router.ts",
          source:
            'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
            'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
        },
        {
          path: "src/app.tsx",
          source:
            'import { Router } from "./router";\nexport default function App() {\n  return <Router>{(props) => <main>{props.children}</main>}</Router>;\n}\n',
        },
        {
          path: "src/routes/tools/index.tsx",
          source: "export default function Tools() {\n  return <main />;\n}\n",
        },
        ...(home === undefined ? [] : [{ path: "src/routes/index.tsx", source: home }]),
      ];
      const snapshot = await fixtureSnapshotV1(
        Object.fromEntries(files.map((file) => [file.path, file.source])),
        { routing: { directory: "src/routes", pages: "files" } },
      );
      return { ...snapshot, filePages: await fileRoutePagesOf(files) };
    };
    const edit =
      'edit src/routes/index.tsx, which still holds code: read it, then send source_edit {"files":[{"kind":"replace","path":"src/routes/index.tsx","replacements":[{"oldText":"<its text to change>","newText":"<the new text>"}]}]} so the file keeps its other code and gains a default export that shows what the request\'s home page shows and a link to each other page it needs';
    const kept = homeRemovedNoticeV1(await saved('export const motto = "Lend and borrow";\n'));
    expect(kept.repair).toEqual({
      id: "place-home-page",
      params: { file: "src/routes/index.tsx", exists: true, pages: [] },
    });
    expect(kept.message.split("\n")).toEqual([SAVED, `E${edit.slice(1)}.`, CHECK]);
    expect(
      homeRemovedMessageV1({ file: "src/routes/index.tsx", exists: true, pages: [TOOLS] }).split(
        "\n",
      )[2],
    ).toBe(
      `Only if not, do this instead: ${edit}, such as <a href="/tools">…</a>; /tools then keeps its URL.`,
    );
    // With the file gone, the whole-file write stays.
    const gone = homeRemovedNoticeV1(await saved(undefined));
    expect(gone.repair).toEqual({
      id: "place-home-page",
      params: { file: "src/routes/index.tsx", pages: [] },
    });
    expect(gone.message.split("\n")[1]).toBe(
      `S${write("/x").slice(1).replace(', such as <a href="/x">…</a>', "")}.`,
    );
  });
});
