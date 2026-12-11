import { describe, expect, it } from "vitest";

import {
  homePlaceholderMessageV1,
  homePlaceholderParamsV1,
  type HomePlaceholderParamsV1,
} from "../src/home-placeholder-notice.js";

// ask-first.volunteer-rota.1 (luna run 20261127T181832856Z-08d49a): the brief named /volunteers,
// the continuation quoted the move, and the sent move left /volunteers serving nothing.
const VOLUNTEERS = {
  path: "/volunteers",
  file: "src/routes/volunteers/index.tsx",
  instance: "i:volunteers-main",
  assembly: "a:kfcf5ffe7db",
  part: "main",
};
const SHIFTS = {
  path: "/shifts",
  file: "src/routes/shifts/index.tsx",
  assembly: "a:shifts",
  part: "main",
};
const params = (...pages: HomePlaceholderParamsV1["pages"]): HomePlaceholderParamsV1 => ({
  file: "src/routes/index.tsx",
  pages,
});
const move = (assembly: string, part = "main") =>
  JSON.stringify({
    operations: [
      {
        kind: "assembly.update",
        id: assembly,
        changes: { placements: { [part]: { kind: "route", routePath: "/" } } },
      },
    ],
  });
/** The one source_edit that writes / by hand, linking `link`. */
const write = (link: string) =>
  'send source_edit {"files":[{"kind":"write","path":"src/routes/index.tsx","source":"export default function Home() {\\n  return <main>…</main>;\\n}\\n"}]}, ' +
  `with what the request's home page shows in place of … and a link to each other page it needs, such as <a href="${link}">…</a>`;
const CHECK =
  'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows what you put there. Check that / links to the other pages the request needs.';
// After a move / is the moved list, so the Check asks for reachability from /.
const MOVED_CHECK =
  'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows the moved list or what you wrote there. Check that links starting at / reach every other page the request needs.';
const STAYS = "the collection's records and the assembly's other pages stay";

describe("KST_HOME_PAGE_STILL_PLACEHOLDER message", () => {
  it("leads with the move of the page that shows the home page's records, then the hand-written / as the exception", () => {
    expect(homePlaceholderMessageV1(params(VOLUNTEERS)).split("\n")).toEqual([
      "Saved. / still shows the starter's empty page (src/routes/index.tsx), and this write added a page at /volunteers.",
      `If /volunteers shows what the request's home page (/) shows and the request does not give the URL /volunteers, send the update below exactly as printed, as one application_write. It moves /volunteers to /, so /volunteers stops serving; ${STAYS}.`,
      `Only if not, do this instead: ${write("/volunteers")}; /volunteers then keeps its URL.`,
      "For /volunteers:",
      move("a:kfcf5ffe7db"),
      MOVED_CHECK,
    ]);
  });

  // ask-first.class-booking.1 (sweep5, run 20261128T091517438Z-ef10bb, frames 1335 and 1720): the
  // brief named /bookings, and "if the request contains that page's path, edit /" sent the model
  // to a page of links while the classes stayed at /classes-2.
  it("with several pages, finds the one that shows the home page's records; a path the request names elsewhere does not turn the choice to the edit", () => {
    const CLASSES = {
      path: "/classes",
      file: "src/routes/classes/index.tsx",
      assembly: "a:classes",
      part: "main",
    };
    const BOOKINGS = {
      path: "/bookings",
      file: "src/routes/bookings/index.tsx",
      assembly: "a:bookings",
      part: "main",
    };
    const TIMETABLE = {
      path: "/classes-2",
      file: "src/routes/classes-2/index.tsx",
      assembly: "a:classes",
      part: "readOnly",
    };
    expect(
      homePlaceholderMessageV1(params(CLASSES, BOOKINGS, TIMETABLE), new Set(["/bookings"])).split(
        "\n",
      ),
    ).toEqual([
      "Saved. / still shows the starter's empty page (src/routes/index.tsx), and this write added pages at /classes, /bookings and /classes-2.",
      "The request contains the path /bookings, so /bookings keeps its URL.",
      `Find the page among /classes and /classes-2 that shows what the request's home page (/) shows, and send the update printed for that page, exactly as printed, as one application_write; send only that one, since / holds one page. It moves that page to /, so its old path stops serving; ${STAYS}.`,
      `Only if none of /classes and /classes-2 shows it, do this instead: ${write("/classes")}; every page then keeps its URL.`,
      "For /classes:",
      move("a:classes"),
      "For /classes-2:",
      move("a:classes", "readOnly"),
      MOVED_CHECK,
    ]);
    expect(
      homePlaceholderMessageV1(params(CLASSES, BOOKINGS, TIMETABLE))
        .split("\n")
        .slice(1, 3),
    ).toEqual([
      `Find the page among /classes, /bookings and /classes-2 that shows what the request's home page (/) shows and whose URL the request does not give, and send the update printed for that page, exactly as printed, as one application_write; send only that one, since / holds one page. It moves that page to /, so its old path stops serving; ${STAYS}.`,
      `Only if no page fits that, do this instead: ${write("/classes")}; every page then keeps its URL.`,
    ]);
  });

  // A brief that gives shifts their own page at /shifts and says nothing about /: the first
  // notice, which has no request text, still keeps /shifts at its URL.
  it("asks the first notice's reader to keep a page whose URL the request gives", () => {
    const [, one, instead] = homePlaceholderMessageV1(params(SHIFTS)).split("\n");
    expect(one).toBe(
      `If /shifts shows what the request's home page (/) shows and the request does not give the URL /shifts, send the update below exactly as printed, as one application_write. It moves /shifts to /, so /shifts stops serving; ${STAYS}.`,
    );
    expect(instead).toBe(
      `Only if not, do this instead: ${write("/shifts")}; /shifts then keeps its URL.`,
    );
    expect(homePlaceholderMessageV1(params(VOLUNTEERS, SHIFTS)).split("\n")[1]).toBe(
      `Find the page among /volunteers and /shifts that shows what the request's home page (/) shows and whose URL the request does not give, and send the update printed for that page, exactly as printed, as one application_write; send only that one, since / holds one page. It moves that page to /, so its old path stops serving; ${STAYS}.`,
    );
  });

  it("prints no move for a page the person named, only the hand-written /", () => {
    expect(
      homePlaceholderMessageV1(params(VOLUNTEERS), new Set(["/volunteers"])).split("\n"),
    ).toEqual([
      "Saved. / still shows the starter's empty page (src/routes/index.tsx), and this write added a page at /volunteers.",
      "The request contains the path /volunteers, so /volunteers keeps its URL.",
      `S${write("/volunteers").slice(1)}.`,
      CHECK,
    ]);
    expect(
      homePlaceholderMessageV1(params(VOLUNTEERS, SHIFTS), new Set(["/volunteers", "/shifts"]))
        .split("\n")
        .slice(1, 3),
    ).toEqual([
      "The request contains the paths /volunteers and /shifts, so /volunteers and /shifts keep their URLs.",
      `S${write("/volunteers").slice(1)}.`,
    ]);
  });

  it("keeps the moves of the pages the person did not name", () => {
    const lines = homePlaceholderMessageV1(params(VOLUNTEERS, SHIFTS), new Set(["/volunteers"]));
    expect(lines.split("\n")).toEqual([
      "Saved. / still shows the starter's empty page (src/routes/index.tsx), and this write added pages at /volunteers and /shifts.",
      "The request contains the path /volunteers, so /volunteers keeps its URL.",
      `If /shifts shows what the request's home page (/) shows, send the update below exactly as printed, as one application_write. It moves /shifts to /, so /shifts stops serving; ${STAYS}.`,
      `Only if /shifts does not show it, do this instead: ${write("/volunteers")}; /shifts then keeps its URL.`,
      "For /shifts:",
      move("a:shifts"),
      MOVED_CHECK,
    ]);
  });

  // ask-first.recipe-box.1 (luna run 20261127T202104610Z-6cf4c5, frame 1854): the brief named no
  // page path and did not describe /; the edit-first note got a page of links, and the recipes,
  // which the build checked for on /, stayed at /recipes.
  it("for a request that contains no page path, names the first-named records' list as the page to move", () => {
    const RECIPES = {
      path: "/recipes",
      file: "src/routes/recipes/index.tsx",
      assembly: "a:recipes",
      part: "main",
    };
    const INGREDIENTS = {
      path: "/ingredients",
      file: "src/routes/ingredients/index.tsx",
      assembly: "a:ingredients",
      part: "main",
    };
    expect(
      homePlaceholderMessageV1(params(RECIPES, INGREDIENTS), new Set(), "move").split("\n"),
    ).toEqual([
      "Saved. / still shows the starter's empty page (src/routes/index.tsx), and this write added pages at /recipes and /ingredients.",
      `The request contains no page's path, so put at / the list page of the records the request names first: send the update printed for that page, exactly as printed, as one application_write; send only that one, since / holds one page. It moves that page to /, so its old path stops serving; ${STAYS}.`,
      `Only if none of /recipes and /ingredients shows it, do this instead: ${write("/recipes")}; every page then keeps its URL.`,
      "For /recipes:",
      move("a:recipes"),
      "For /ingredients:",
      move("a:ingredients"),
      MOVED_CHECK,
    ]);
    expect(
      homePlaceholderMessageV1(params(RECIPES), new Set(), "move").split("\n").slice(1),
    ).toEqual([
      `The request contains no page's path, so put /recipes at /: send the update below exactly as printed, as one application_write. It moves /recipes to /, so /recipes stops serving; ${STAYS}.`,
      `Only if /recipes does not show it, do this instead: ${write("/recipes")}; /recipes then keeps its URL.`,
      "For /recipes:",
      move("a:recipes"),
      MOVED_CHECK,
    ]);
    // With no page to move, the hand-written / stays the only choice.
    const about = params({ path: "/about", file: "src/routes/about/index.tsx" });
    expect(homePlaceholderMessageV1(about, new Set(), "move")).toBe(
      homePlaceholderMessageV1(about),
    );
    expect(homePlaceholderMessageV1(about).split("\n").slice(1)).toEqual([
      `S${write("/about").slice(1)}.`,
      CHECK,
    ]);
  });

  it("reads its repair params back from a tool result and nothing else", () => {
    const repair = params(VOLUNTEERS, { path: "/about", file: "src/routes/about/index.tsx" });
    expect(homePlaceholderParamsV1(JSON.parse(JSON.stringify(repair)))).toEqual(repair);
    for (const value of [
      undefined,
      "src/routes/index.tsx",
      { file: "src/routes/index.tsx" },
      { file: "src/routes/index.tsx", pages: [{ path: "/a" }] },
      { file: "src/routes/index.tsx", pages: [{ ...VOLUNTEERS, assembly: 1 }] },
    ])
      expect(homePlaceholderParamsV1(value)).toBeUndefined();
  });
});
