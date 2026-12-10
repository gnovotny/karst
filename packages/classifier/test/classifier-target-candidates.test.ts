import { describe, expect, test } from "vitest";
import type { SourceCandidateV1 } from "@karst/authoring-surface/source-candidates";
import {
  CLASSIFIER_CONFIGURATION,
  classifierQuestionRoom,
  estimateClassifierTokens,
  packClassifierRequests,
  type ClassifierChoiceQuestion,
  type ClassifierConfiguration,
} from "../src/client.js";
import {
  CANDIDATE_OPTION_MIN_CHARS_V1,
  CANDIDATE_SHOWN_TEXT_CHARS_V1,
  candidateShownTextV1,
  orderAndPackCandidates,
  packCandidateGroups,
  type CandidateChoiceBudgetV1,
  type CandidateShownV1,
  type PackedOptionsV1,
} from "../src/target-candidates.js";
import { joinPageEvidenceV1 } from "../src/page-targets.js";

const ROSTER = `b3:${"1".repeat(32)}` as const;
const HASH = `b3:${"2".repeat(32)}` as const;
const address = (path: string, siteId: string) => ({
  rosterId: ROSTER,
  ref: { container: { kind: "module" as const, modulePath: path }, siteId },
});

let sites = 0;
/** A JSX element candidate as the semantic facts seam lists it. */
function element(
  tag: string,
  excerpt: string,
  at: { component?: string; path?: string; parent?: SourceCandidateV1 } = {},
): SourceCandidateV1 {
  const path = at.path ?? "src/App.tsx";
  return {
    kind: "jsx-site",
    address: address(path, `s${++sites}`),
    label: `<${tag}>`,
    tag,
    excerpt,
    module: { path, sourceHash: HASH },
    head: { kind: "intrinsic", tag },
    parent: at.parent === undefined ? null : (at.parent.address as ReturnType<typeof address>),
    ...(at.component === undefined
      ? {}
      : { component: { kind: "component" as const, path, name: at.component } }),
  };
}
function component(name: string, excerpt: string): SourceCandidateV1 {
  return {
    kind: "component",
    address: address("src/App.tsx", `s${++sites}`),
    label: name,
    excerpt,
    module: { path: "src/App.tsx", sourceHash: HASH },
    ref: { kind: "component", path: "src/App.tsx", name },
  };
}

const NONE = { none: "None of the listed source sites is the one the description refers to." };
function budget(
  limits: Partial<ClassifierConfiguration> = {},
  criteria: Record<string, string> = NONE,
  state: unknown = { description: "x" },
): CandidateChoiceBudgetV1 {
  return {
    limits: { ...CLASSIFIER_CONFIGURATION, ...limits },
    state,
    id: "target",
    question: { type: "choice", instructions: "Choose the site.", criteria },
  };
}
/** The question a caller sends: the packed options beside its own. */
function questionOf(
  packed: PackedOptionsV1<unknown>,
  from: CandidateChoiceBudgetV1,
): ClassifierChoiceQuestion {
  return {
    ...from.question,
    criteria: {
      ...Object.fromEntries(packed.options.map((option) => [option.key, option.criterion])),
      ...from.question.criteria,
    },
  };
}
/** Whether the client's own check takes the question beside the budget's state. */
function accepted(packed: PackedOptionsV1<unknown>, from: CandidateChoiceBudgetV1): boolean {
  return (
    "chunks" in
    packClassifierRequests({ ...CLASSIFIER_CONFIGURATION, ...from.limits }, from.state, [
      ["target", questionOf(packed, from)],
    ])
  );
}
const labels = (packed: PackedOptionsV1<SourceCandidateV1>) =>
  packed.options.map((option) => option.item.label);

describe("orderAndPackCandidates", () => {
  test("orders by matched spans and keeps source order among equals", () => {
    const candidates = [
      element("nav", '<nav><a href="/">Home</a></nav>'),
      element("form", '<form><input name="title" /><button>Save</button></form>'),
      element("button", "<button>Save</button>"),
      element("button", "<button>Cancel</button>"),
      element("Heading", "<Heading>{title}</Heading>", { component: "OrderForm" }),
    ];
    const packed = orderAndPackCandidates({
      description: "make the Save button red",
      candidates,
      budget: budget(),
    });
    // "save", "button" and "save button" match the two elements holding the phrase; "button" alone the third.
    expect(packed.options.map((option) => option.item)).toEqual([
      candidates[1],
      candidates[2],
      candidates[3],
      candidates[0],
      candidates[4],
    ]);
    expect(packed.options.map((option) => option.key)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
    expect(packed.rest).toEqual([]);
    expect(packed.options[1]!.criterion).toBe(
      "JSX element <button> in src/App.tsx:\n<button>Save</button>",
    );
    expect(packed.options[4]!.criterion).toBe(
      "JSX element <Heading> in src/App.tsx inside component OrderForm:\n<Heading>{title}</Heading>",
    );

    // A component name matches by its words; nothing matched leaves the candidates as listed.
    expect(
      labels(
        orderAndPackCandidates({
          description: "the order form heading",
          candidates,
          budget: budget(),
        }),
      )[0],
    ).toBe("<Heading>");
    expect(
      labels(orderAndPackCandidates({ description: "the footer", candidates, budget: budget() })),
    ).toEqual(["<nav>", "<form>", "<button>", "<button>", "<Heading>"]);
    const named = [
      component("Sidebar", "export function Sidebar() {"),
      component("CardTitle", "export function CardTitle() {"),
    ];
    expect(
      labels(
        orderAndPackCandidates({
          description: "the card title",
          candidates: named,
          budget: budget(),
        }),
      ),
    ).toEqual(["CardTitle", "Sidebar"]);
  });

  test("page evidence matches rendered text and ranks in view, then rendered, then mounted, after the description's matches", () => {
    const candidates = [
      element("p", "<p>{note}</p>"),
      element("h3", "<h3>{props.title}</h3>", { component: "InfoCard" }),
      element("footer", "<footer>{total}</footer>"),
      element("h2", "<h2>Archive</h2>"),
      element("span", "<span>{count}</span>"),
    ];
    const shown = new Map<SourceCandidateV1, CandidateShownV1>([
      [
        candidates[1]!,
        { texts: ["Customers", "Orders"], inViewport: true, mounted: true, selected: true },
      ],
      [
        candidates[2]!,
        { texts: ["Order totals"], inViewport: false, mounted: true, selected: false },
      ],
      [candidates[3]!, { texts: [], inViewport: false, mounted: true, selected: false }],
      [candidates[4]!, { texts: ["3"], inViewport: true, mounted: true, selected: false }],
    ]);
    // "totals" matches only what the page rendered; the rest have no match and take the page's order.
    const packed = orderAndPackCandidates({
      description: "make the totals bigger",
      candidates,
      budget: budget(),
      shown: (candidate) => shown.get(candidate),
    });
    expect(packed.options.map((option) => option.item)).toEqual([
      candidates[2],
      candidates[1],
      candidates[4],
      candidates[3],
      candidates[0],
    ]);
    expect(packed.options.map((option) => option.criterion.split(":\n")[0])).toEqual([
      'JSX element <footer> in src/App.tsx, shown on the page as "Order totals"',
      'JSX element <h3> in src/App.tsx inside component InfoCard, selected by the user on the page, shown on the page as "Customers" and 1 other text',
      'JSX element <span> in src/App.tsx, shown on the page as "3"',
      "JSX element <h2> in src/App.tsx",
      "JSX element <p> in src/App.tsx",
    ]);
    // A rendered text is quoted up to its bound.
    expect(
      candidateShownTextV1({
        texts: ["x".repeat(100)],
        inViewport: false,
        mounted: true,
        selected: false,
      }),
    ).toBe(`, shown on the page as "${"x".repeat(CANDIDATE_SHOWN_TEXT_CHARS_V1)}…"`);
  });

  test("a pick the request names by its @ spelling is selected under that spelling", () => {
    const link = {
      role: "element",
      use: 0,
      occurrence: { kind: "jsx-site", basis: { kind: "project" }, site: { siteId: "s1" } },
    } as const;
    const evidence = joinPageEvidenceV1(
      {
        snapshotId: "page_1",
        route: "/",
        title: "Shop",
        status: "valid",
        picks: [
          {
            position: 0,
            text: "Shop",
            kind: "links",
            links: [link as never],
            part: null,
            spelling: "@Header",
          },
          { position: 1, text: "Shop", kind: "links", links: [link as never], part: null },
        ],
        rows: [],
        components: [],
        automatic: true,
        bases: [],
        incomplete: [],
        evidence: true,
      },
      () => ({ key: "header" }),
      () => false,
    );
    const shown = evidence.shown.get("header");
    expect(shown).toMatchObject({ selected: true, spellings: ["@Header"] });
    expect(candidateShownTextV1(shown)).toBe(
      ", selected by the user on the page and named @Header in the request",
    );
  });

  test("candidates that would read the same carry what encloses each, then their position in the order given", () => {
    const section = element("section", "<section><button>Save</button></section>", {
      component: "App",
    });
    const footer = element("footer", "<footer><button>Save</button></footer>", {
      component: "App",
    });
    const first = element("button", "<button>Save</button>", { component: "App", parent: section });
    const second = element("button", "<button>Save</button>", { component: "App", parent: footer });
    const paragraphs = [
      element("p", "<p>Same</p>", { component: "App" }),
      element("p", "<p>Same</p>", { component: "App" }),
    ];
    const packed = orderAndPackCandidates({
      description: "x",
      candidates: [section, first, footer, second, ...paragraphs],
      budget: budget(),
    });
    const criterion = (item: SourceCandidateV1) =>
      packed.options.find((option) => option.item === item)!.criterion;
    expect(criterion(first)).toBe(
      "JSX element <button> in src/App.tsx inside component App, inside <section>:\n<button>Save</button>",
    );
    expect(criterion(second)).toBe(
      "JSX element <button> in src/App.tsx inside component App, inside <footer>:\n<button>Save</button>",
    );
    expect(paragraphs.map(criterion)).toEqual(
      ["1st", "2nd"].map(
        (position) =>
          `JSX element <p> in src/App.tsx inside component App, the ${position} of 2 alike in source order:\n<p>Same</p>`,
      ),
    );
    // A candidate nothing else reads like is described as before.
    expect(criterion(section)).toBe(
      "JSX element <section> in src/App.tsx inside component App:\n<section><button>Save</button></section>",
    );
  });

  test("offers the best matches when a budget that already holds other options has room for fewer", () => {
    const candidates = [
      ...Array.from({ length: 6 }, (_, index) => element("li", `<li>Row ${index}</li>`)),
      element("button", "<button>Archive</button>"),
    ];
    const held = { instance: "The catalog instance OrdersTable.", ...NONE };
    const from = budget({ maxChoiceOptions: 5 }, held);
    const packed = orderAndPackCandidates({
      description: "the archive button",
      candidates,
      budget: from,
    });
    // Five options less the caller's two leave three; the match is listed last in source and offered first.
    expect(labels(packed)).toEqual(["<button>", "<li>", "<li>"]);
    expect(packed.rest).toEqual(candidates.slice(2, 6));
    expect(Object.keys(questionOf(packed, from).criteria)).toEqual([
      "c1",
      "c2",
      "c3",
      "instance",
      "none",
    ]);
    expect(accepted(packed, from)).toBe(true);
    expect(
      orderAndPackCandidates({
        description: "the archive button",
        candidates,
        budget: budget({ maxChoiceOptions: 5 }),
      }).options,
    ).toHaveLength(4);
    // A caller whose own options fill the Choice gets no candidate option.
    expect(
      orderAndPackCandidates({
        description: "the archive button",
        candidates,
        budget: budget({ maxChoiceOptions: 2 }, held),
      }),
    ).toEqual({ options: [], rest: [candidates[6], ...candidates.slice(0, 6)] });
  });

  test("shrinks excerpts before it leaves a candidate out, within the client's estimate", () => {
    const long = (index: number) =>
      element("p", `<p>${`paragraph ${index} `.repeat(30)}`.slice(0, 240) + "…");
    const candidates = Array.from({ length: 40 }, (_, index) => long(index));
    const excerpts = (packed: PackedOptionsV1<SourceCandidateV1>) =>
      packed.options.map((option) => option.criterion.split("\n")[1]!);

    const roomy = budget();
    const whole = orderAndPackCandidates({ description: "a paragraph", candidates, budget: roomy });
    expect(whole.rest).toEqual([]);
    expect(excerpts(whole)).toEqual(candidates.map((candidate) => candidate.excerpt));

    // 40 full options are about 5,700 estimated tokens: 3,500 keep every candidate with shorter excerpts.
    const tight = budget({ maxStateAndQuestionTokens: 3_500 });
    const shrunk = orderAndPackCandidates({
      description: "a paragraph",
      candidates,
      budget: tight,
    });
    expect(shrunk.rest).toEqual([]);
    const lengths = new Set(excerpts(shrunk).map((excerpt) => excerpt.length));
    expect(lengths.size).toBe(1);
    const [length] = [...lengths];
    expect(length).toBeGreaterThan(CANDIDATE_OPTION_MIN_CHARS_V1);
    expect(length).toBeLessThan(241);
    expect(
      excerpts(shrunk).every(
        (excerpt, index) =>
          excerpt.endsWith("…") && candidates[index]!.excerpt.startsWith(excerpt.slice(0, -1)),
      ),
    ).toBe(true);
    expect(accepted(shrunk, tight)).toBe(true);
    // The shared bound is the largest that fits: one more option's worth of budget is not left unused.
    const wider = shrunk.options.map((option) => ({
      ...option,
      criterion: `${option.criterion}x`,
    }));
    expect(accepted({ options: wider, rest: [] }, tight)).toBe(false);

    // When not all fit at the excerpt floor the tail is left out, in order, and the options kept
    // share the largest bound that then fits.
    const tiny = budget({ maxStateAndQuestionTokens: 1_000 });
    const cut = orderAndPackCandidates({ description: "a paragraph", candidates, budget: tiny });
    expect(cut.options.length).toBeGreaterThan(0);
    expect(cut.rest).toEqual(candidates.slice(cut.options.length));
    const kept = new Set(excerpts(cut).map((excerpt) => excerpt.length));
    expect(kept.size).toBe(1);
    expect([...kept][0]).toBeGreaterThan(CANDIDATE_OPTION_MIN_CHARS_V1);
    expect(accepted(cut, tiny)).toBe(true);
    expect(
      accepted(
        {
          options: cut.options.map((option) => ({ ...option, criterion: `${option.criterion}x` })),
          rest: [],
        },
        tiny,
      ),
    ).toBe(false);
    // One more candidate does not fit even at the floor.
    const next = {
      key: "next",
      item: cut.rest[0]!,
      criterion: `JSX element <p> in src/App.tsx:\n${cut.rest[0]!.excerpt.slice(0, CANDIDATE_OPTION_MIN_CHARS_V1)}…`,
    };
    const floor = cut.options.map((option) => ({
      ...option,
      criterion: `${option.criterion.split("\n")[0]}\n${option.item.excerpt.slice(0, CANDIDATE_OPTION_MIN_CHARS_V1)}…`,
    }));
    expect(accepted({ options: floor, rest: [] }, tiny)).toBe(true);
    expect(accepted({ options: [...floor, next], rest: [] }, tiny)).toBe(false);

    // The state, the caller's options and longer keys all take room from the candidates.
    const count = (
      from: CandidateChoiceBudgetV1,
      key?: (candidate: SourceCandidateV1, index: number) => string,
    ) =>
      orderAndPackCandidates({
        description: "a paragraph",
        candidates,
        budget: from,
        ...(key === undefined ? {} : { key }),
      }).options.length;
    const base = count(tiny);
    expect(
      count(budget({ maxStateAndQuestionTokens: 1_000 }, NONE, { description: "x".repeat(600) })),
    ).toBeLessThan(base);
    expect(
      count(budget({ maxStateAndQuestionTokens: 1_000 }, { ...NONE, other: "y".repeat(600) })),
    ).toBeLessThan(base);
    expect(count(tiny, (_candidate, index) => `candidate-with-a-long-key-${index}`)).toBeLessThan(
      base,
    );
    const keyed = orderAndPackCandidates({
      description: "a paragraph",
      candidates,
      budget: tiny,
      key: (_candidate, index) => `candidate-with-a-long-key-${index}`,
    });
    expect(accepted(keyed, tiny)).toBe(true);
    // A state that leaves no room offers nothing.
    expect(
      count(budget({ maxStateAndQuestionTokens: 1_000 }, NONE, { description: "x".repeat(4_000) })),
    ).toBe(0);
  });

  test("at equal state-plus-question and request limits the whole request binds: a question of the room fits, one byte more or one token less does not", () => {
    const state = { description: "make the Save button red" };
    const id = "edit-target";
    const empty: ClassifierChoiceQuestion = { type: "choice", instructions: "", criteria: NONE };
    /** A question whose JSON takes exactly `bytes` UTF-8 bytes. */
    const sized = (bytes: number): ClassifierChoiceQuestion => ({
      ...empty,
      instructions: "a".repeat(bytes - JSON.stringify(empty).length),
    });
    const at = (limit: number) => ({
      ...CLASSIFIER_CONFIGURATION,
      maxStateAndQuestionTokens: limit,
      maxRequestTokens: limit,
    });
    // Both parities: a request of an odd byte count rounds up to the next token.
    for (const limit of [4_000, 4_001]) {
      const room = classifierQuestionRoom(at(limit), state, id);
      // The request's envelope (model, id, frame) makes it the bound, under the state-plus-question one.
      expect(room).toBeLessThan(2 * (limit - estimateClassifierTokens(JSON.stringify(state))));
      const fits = (config: ClassifierConfiguration, bytes: number) =>
        "chunks" in packClassifierRequests(config, state, [[id, sized(bytes)]]);
      expect(fits(at(limit), room)).toBe(true);
      expect(fits(at(limit), room + 1)).toBe(false);
      expect(fits(at(limit - 1), room)).toBe(false);
    }
    // Candidates packed at equal limits fit the request, and the bound they share is the largest that does.
    const candidates = Array.from({ length: 40 }, (_, index) =>
      element("p", `<p>${`paragraph ${index} `.repeat(30)}`.slice(0, 240) + "…"),
    );
    const equal = budget(
      { maxStateAndQuestionTokens: 3_500, maxRequestTokens: 3_500 },
      NONE,
      state,
    );
    const packed = orderAndPackCandidates({
      description: "a paragraph",
      candidates,
      budget: equal,
    });
    expect(packed.rest).toEqual([]);
    expect(packed.options.every((option) => option.criterion.endsWith("…"))).toBe(true);
    expect(accepted(packed, equal)).toBe(true);
    const wider = packed.options.map((option) => ({
      ...option,
      criterion: `${option.criterion}x`,
    }));
    expect(accepted({ options: wider, rest: [] }, equal)).toBe(false);
  });

  test("a cut never lengthens an excerpt", () => {
    // 200 excerpts one character over the floor and one long one. A cut to the floor would make each
    // short one two bytes larger (the ellipsis is three), and then four candidates would not fit.
    const short = Array.from({ length: 200 }, (_, index) =>
      element("b", `<b>${String(index).padStart(3, "0")}${"x".repeat(51)}</b>`),
    );
    const candidates = [
      ...short,
      element("p", `<p>${"long text ".repeat(30)}`.slice(0, 240) + "…"),
    ];
    expect(short.every((candidate) => candidate.excerpt.length === 61)).toBe(true);
    // The smallest limit at which all 201 fit.
    const from = budget({ maxStateAndQuestionTokens: 10_481 });
    const packed = orderAndPackCandidates({ description: "the footer", candidates, budget: from });
    expect(packed.rest).toEqual([]);
    expect(packed.options.slice(0, 200).map((option) => option.criterion.split("\n")[1])).toEqual(
      short.map((candidate) => candidate.excerpt),
    );
    expect(packed.options[200]!.criterion.split("\n")[1]!.length).toBeLessThan(241);
    expect(accepted(packed, from)).toBe(true);
    expect(
      orderAndPackCandidates({
        description: "the footer",
        candidates,
        budget: budget({ maxStateAndQuestionTokens: 10_480 }),
      }).rest,
    ).toHaveLength(1);
  });

  test("never cuts an excerpt inside a surrogate pair", () => {
    // Each excerpt differs, so no option carries the fact that tells look-alikes apart.
    const candidates = Array.from({ length: 30 }, (_, index) =>
      element("p", `<p>${String(index).padStart(2, "0")}${"😀".repeat(110)}`),
    );
    const packed = orderAndPackCandidates({
      description: "smile",
      candidates,
      budget: budget({ maxStateAndQuestionTokens: 3_000 }),
    });
    expect(packed.options.length).toBe(30);
    for (const option of packed.options) {
      expect(option.criterion.endsWith("…")).toBe(true);
      // With the u flag only a lone surrogate is a surrogate code point.
      expect(/\p{Cs}/u.test(option.criterion)).toBe(false);
    }
  });
});

describe("packCandidateGroups", () => {
  const form = element("form", "<form><label>Name</label><Button>Save</Button></form>", {
    component: "OrderForm",
  });
  const label = element("label", "<label>Name</label>", { component: "OrderForm", parent: form });
  const save = element("Button", "<Button>Save</Button>", { component: "OrderForm", parent: form });
  const list = element("ul", "<ul><li>{row.name}</li><li>{row.total}</li></ul>", {
    component: "OrderList",
    path: "src/List.tsx",
  });
  const name = element("li", "<li>{row.name}</li>", {
    component: "OrderList",
    path: "src/List.tsx",
    parent: list,
  });
  const total = element("li", "<li>{row.total}</li>", {
    component: "OrderList",
    path: "src/List.tsx",
    parent: list,
  });
  const banner = element("aside", "<aside>Notice</aside>");
  const candidates = [list, name, total, form, label, save, banner];
  const texts = new Map<SourceCandidateV1, string>([
    [form, "NameSave"],
    [label, "Name"],
    [save, "Save"],
    [list, "{…}{…}"],
    [name, "{…}"],
    [total, "{…}"],
    [banner, "Notice"],
  ]);
  const text = (candidate: SourceCandidateV1) => texts.get(candidate);
  const HELD = { none: "No listed option holds the element the description refers to." };

  test("lists each component's elements with the innermost literal text, the best match first", () => {
    const from = budget({}, HELD);
    const packed = packCandidateGroups({
      description: "the save button",
      candidates,
      text,
      budget: from,
    });
    expect(packed.rest).toEqual([]);
    expect(packed.options.map((option) => [option.key, option.criterion])).toEqual([
      [
        "g1",
        'JSX elements written in component OrderForm in src/App.tsx:\n<form>, <Button> "Save", <label> "Name"',
      ],
      ["g2", "JSX elements written in component OrderList in src/List.tsx:\n<ul>, <li>"],
      ["g3", 'JSX elements written outside any component:\n<aside> "Notice"'],
    ]);
    expect(packed.options[0]!.item).toEqual({
      component: { kind: "component", path: "src/App.tsx", name: "OrderForm" },
      candidates: [form, save, label],
    });
    expect(packed.options[2]!.item).toEqual({ candidates: [banner] });
    expect(accepted(packed, from)).toBe(true);
  });

  test("shrinks listings, then leaves groups out when they cannot all be options", () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      element(`Field${index}`, `<Field${index} />`, { component: "Wide" }),
    );
    const wide = packCandidateGroups({
      description: "a field",
      candidates: [...many, banner],
      text,
      budget: budget({ maxStateAndQuestionTokens: 220 }, HELD),
    });
    expect(wide.rest).toEqual([]);
    expect(wide.options[0]!.criterion).toMatch(
      /^JSX elements written in component Wide in src\/App\.tsx:\n<Field0>, .*…$/u,
    );
    expect(wide.options[0]!.item.candidates).toEqual(many);

    const packed = packCandidateGroups({
      description: "the save button",
      candidates,
      text,
      budget: budget({ maxChoiceOptions: 3 }, HELD),
    });
    expect(packed.options.map((option) => option.item.component?.name)).toEqual([
      "OrderForm",
      "OrderList",
    ]);
    expect(packed.rest).toEqual([{ candidates: [banner] }]);
  });
});
