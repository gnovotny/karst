import { describe, expect, it } from "vitest";
import { nodeAtPath, type NormNode } from "@karst/nf-core";
import { mergeNfTreesV1, type NfTreeMergeV1 } from "../src/instance-merge";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { printTopLevelDecl } from "../src/print";
import { normalizeProjectModulesSync } from "../src/project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const PRELUDE =
  "const Form = (props: any) => null; const List = (props: any) => null; const href = (id: string) => id;\n";

/** The declaration `View` of `body`, normalized with the prelude's bindings. */
function view(body: string): NormNode {
  const module = normalizeProjectModulesSync(
    [{ path: "src/view.tsx", source: `${PRELUDE}function View() { ${body} }` }],
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  ).files[0]!.nf;
  return module.children.at(-1)!;
}

const print = (node: NormNode) => printTopLevelDecl(node, SINGLE_SOURCE_PRINT_SPECIFIERS);

function merge(base: string, theirs: string, ours: string): NfTreeMergeV1 {
  return mergeNfTreesV1(view(base), view(theirs), view(ours));
}

/** The merge succeeds and prints as `expected` does. */
function expectMerged(result: NfTreeMergeV1, expected: string): void {
  expect(result.kind).toBe("merged");
  if (result.kind !== "merged") return;
  expect(print(result.node)).toBe(print(view(expected)));
  expect(result.node.id).toBe(view(expected).id);
}

describe("three-way member merge", () => {
  it("takes the changed side when the other equals the base (rule 1)", () => {
    const base = `return <div class="a">x</div>;`,
      edited = `return <div class="b">x</div>;`;
    expectMerged(merge(base, edited, base), edited);
    expectMerged(merge(base, base, edited), edited);
    expectMerged(merge(base, edited, edited), edited);
    const kept = merge(base, edited, base);
    expect(kept.kind === "merged" && kept.kept.map((row) => row.change)).toEqual(["changed"]);
    const ours = merge(base, base, edited);
    expect(ours.kind === "merged" && ours.kept).toEqual([]);
  });

  it("aligns list items whose object keys differ only in order, and keeps the hand order", () => {
    // Generated code orders keys one way, the hand-written code another.
    const base = `return <List columns={[{ header: "Title", key: "title" }, { header: "Status", key: "status" }]} />;`;
    const theirs = `return <List columns={[{ key: "title", header: "Todo" }, { key: "status", header: "Status" }]} />;`;
    // Ours appends a column: the reordered item is no change, the relabelled one a change.
    const appended = merge(
      base,
      theirs,
      `return <List columns={[{ header: "Title", key: "title" }, { header: "Status", key: "status" }, { header: "Due", key: "due" }]} />;`,
    );
    expectMerged(
      appended,
      `return <List columns={[{ key: "title", header: "Todo" }, { key: "status", header: "Status" }, { header: "Due", key: "due" }]} />;`,
    );
    expect(appended.kind === "merged" && appended.kept.map((row) => row.change)).toEqual([
      "changed",
    ]);
    // Ours changes the item theirs only reordered: the change lands in the hand order.
    expectMerged(
      merge(
        base,
        theirs,
        `return <List columns={[{ header: "Title", key: "title" }, { header: "State", key: "status" }]} />;`,
      ),
      `return <List columns={[{ key: "title", header: "Todo" }, { key: "status", header: "State" }]} />;`,
    );
    // Both sides reorder one way: the merge takes that order; two orders conflict.
    expectMerged(
      merge(
        base,
        theirs,
        `return <List columns={[{ key: "title", header: "Title" }, { key: "status", header: "State" }]} />;`,
      ),
      `return <List columns={[{ key: "title", header: "Todo" }, { key: "status", header: "State" }]} />;`,
    );
    const orders = merge(
      `return <List a={{ x: 1, y: 2, z: 3 }} />;`,
      `return <List a={{ y: 2, x: 1, z: 3 }} />;`,
      `return <List a={{ x: 1, z: 3, y: 2 }} />;`,
    );
    expect(orders.kind === "conflict" && orders.conflicts[0]!.reason).toBe("reordered");
    // Ours removes the item theirs only reordered: nothing of theirs is lost.
    expectMerged(
      merge(base, theirs, `return <List columns={[{ header: "Title", key: "title" }]} />;`),
      `return <List columns={[{ key: "title", header: "Todo" }]} />;`,
    );
  });

  it("aligns attributes by name: adds, removals and both sides on one attribute", () => {
    const base = `return <List a={1} b={2} />;`;
    // Theirs removes b; ours adds c.
    expectMerged(
      merge(base, `return <List a={1} />;`, `return <List a={1} b={2} c={3} />;`),
      `return <List a={1} c={3} />;`,
    );
    // Theirs adds d before b; ours changes a.
    expectMerged(
      merge(base, `return <List a={1} d={4} b={2} />;`, `return <List a={5} b={2} />;`),
      `return <List a={5} d={4} b={2} />;`,
    );
    // Both change b differently.
    const both = merge(base, `return <List a={1} b={3} />;`, `return <List a={1} b={4} />;`);
    expect(both.kind).toBe("conflict");
    expect(both.kind === "conflict" && both.conflicts.map((row) => row.reason)).toEqual([
      "both-changed",
    ]);
    // Theirs removes b; ours changes it.
    const removed = merge(base, `return <List a={1} />;`, `return <List a={1} b={4} />;`);
    expect(removed.kind === "conflict" && removed.conflicts[0]!.reason).toBe("removed-changed");
    // Both add the same attribute alike: one copy.
    expectMerged(
      merge(base, `return <List a={1} b={2} c={3} />;`, `return <List a={1} b={2} c={3} />;`),
      `return <List a={1} b={2} c={3} />;`,
    );
    // Both add one name differently.
    const added = merge(
      base,
      `return <List a={1} b={2} c={3} />;`,
      `return <List a={1} b={2} c={4} />;`,
    );
    expect(added.kind === "conflict" && added.conflicts[0]!.reason).toBe("same-position");
  });

  it("aligns object properties by key", () => {
    expectMerged(
      merge(`return { a: 1, b: 2 };`, `return { a: 9, b: 2 };`, `return { a: 1, b: 2, c: 3 };`),
      `return { a: 9, b: 2, c: 3 };`,
    );
  });

  it("takes ours for a removed key that restore names, changed or not, and keeps the other edits", () => {
    /** A collection declaration with `fields`, and the path of its fields object literal. */
    const plants = (fields: string) =>
      normalizeProjectModulesSync(
        [
          {
            path: "src/plants.ts",
            source: `import { collection } from "karst/db";\nexport const plants = collection("plants", { ${fields} });`,
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ).files[0]!.nf.children.at(-1)!;
    const owner = (node: NormNode, path: number[] = []): number[] | undefined => {
      if (node.kind === "ObjectLit") return path;
      for (const [index, child] of node.children.entries()) {
        const found = owner(child, [...path, index]);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    const A = `a: { type: "text" }`,
      B = `b: { required: true, type: "text" }`,
      C = `c: { type: "number" }`;
    const base = plants(`${A}, ${B}, ${C}`);
    // The hand edit removed b and gave c a default.
    const theirs = plants(`${A}, c: { default: 0, type: "number" }`);
    const restoring = (ours: string, key: string) =>
      mergeNfTreesV1(base, theirs, plants(ours), [{ owner: owner(base)!, keys: new Set([key]) }]);
    const merged = (result: NfTreeMergeV1, fields: string) => {
      expect(result.kind).toBe("merged");
      if (result.kind === "merged") expect(print(result.node)).toBe(print(plants(fields)));
    };
    merged(
      restoring(`${A}, b: { type: "text" }, ${C}`, "b"),
      `${A}, b: { type: "text" }, c: { default: 0, type: "number" }`,
    );
    // Ours equal to the base still puts b back.
    merged(restoring(`${A}, ${B}, ${C}`, "b"), `${A}, ${B}, c: { default: 0, type: "number" }`);
    // Another key named keeps the conflict.
    const other = restoring(`${A}, b: { type: "text" }, ${C}`, "c");
    expect(other.kind === "conflict" && other.conflicts[0]!.reason).toBe("removed-changed");
  });

  it("merges an append beside a deletion at the end of an ordered list", () => {
    expectMerged(
      merge(`return [1, 2, 3];`, `return [1, 2];`, `return [1, 2, 3, 4];`),
      `return [1, 2, 4];`,
    );
    // A change at the start and an insertion in the middle.
    expectMerged(
      merge(`return [1, 2, 3];`, `return [9, 2, 3];`, `return [1, 2, 5, 3];`),
      `return [9, 2, 5, 3];`,
    );
    // An insertion before the other side's replaced range stays before it.
    expectMerged(
      merge(`return [1, 2, 3];`, `return [1, 7, 8];`, `return [1, 6, 2, 3];`),
      `return [1, 6, 7, 8];`,
    );
  });

  it("refuses two insertions at one position, and a deletion against a change", () => {
    const inserted = merge(`return [1, 2];`, `return [1, 2, 3];`, `return [1, 2, 4];`);
    expect(inserted.kind === "conflict" && inserted.conflicts[0]!.reason).toBe("same-position");
    const removed = merge(`return [1, 2, 3];`, `return [1, 3];`, `return [1, 5, 3];`);
    expect(removed.kind === "conflict" && removed.conflicts[0]!.reason).toBe("removed-changed");
    const deleted = merge(`return [1, 2, 3];`, `return [1];`, `return [1, 5, 3];`);
    expect(deleted.kind === "conflict" && deleted.conflicts[0]!.reason).toBe("removed-changed");
    // The same insertion on both sides is one insertion.
    expectMerged(
      merge(`return [1, 2];`, `return [1, 2, 3];`, `return [1, 2, 3];`),
      `return [1, 2, 3];`,
    );
  });

  it("treats atoms as leaves", () => {
    const conflict = merge(`return "a";`, `return "b";`, `return "c";`);
    expect(conflict.kind === "conflict" && conflict.conflicts[0]!.reason).toBe("both-changed");
    expectMerged(merge(`return "a";`, `return "b";`, `return "b";`), `return "b";`);
    // A class string changed on one side and its element's content on the other merges; the
    // same class string changed on both does not merge inside the token.
    expectMerged(
      merge(
        `return <p class="a b">x</p>;`,
        `return <p class="a c">x</p>;`,
        `return <p class="a b">y</p>;`,
      ),
      `return <p class="a c">y</p>;`,
    );
    const token = merge(
      `return <p class="a b">x</p>;`,
      `return <p class="a c">x</p>;`,
      `return <p class="d b">x</p>;`,
    );
    expect(token.kind).toBe("conflict");
  });

  it("merges the sol medium trace: a style edit, then a field add", () => {
    const fields = (rows: string) => `fields={[${rows}]}`;
    const title = `{ name: "title", label: "Title", input: "text", required: true }`;
    const status = `{ name: "status", label: "Status", input: "select" }`;
    const priority = `{ name: "priority", label: "Priority", input: "select" }`;
    const due = `{ name: "dueDate", label: "Due date", input: "date" }`;
    const columns = (rows: string) => `columns={[${rows}]}`;
    const page = (
      main: string,
      heading: string,
      create: string,
      list: string,
      edit: string,
      titleHref: boolean,
    ) =>
      `return (<main class="${main}"><h1 class="${heading}">Tasks</h1>` +
      `<Form dialog ${create} /><List ${list}${titleHref ? ` titleHref={(id: string) => href(id)}` : ""} ` +
      `rowActions={[<Form ${edit} />]} /></main>);`;
    const wide = "mx-auto grid w-full max-w-7xl grid-cols-1 gap-6 px-4 py-8 sm:px-6",
      narrow = "mx-auto grid w-full max-w-3xl grid-cols-1 gap-8 px-5 py-16 sm:px-8",
      small = "min-w-0 truncate text-2xl font-semibold tracking-tight",
      large = "min-w-0 truncate text-4xl font-semibold tracking-tight";
    const header = (label: string, key: string) => `{ header: "${label}", key: "${key}" }`;
    const base = page(
      wide,
      small,
      fields(`${title}, ${status}, ${priority}`),
      columns(
        `${header("Title", "title")}, ${header("Status", "status")}, ${header("Priority", "priority")}`,
      ),
      fields(`${title}, ${status}, ${priority}`),
      true,
    );
    const todo = `{ name: "title", label: "Todo", input: "text", required: true }`;
    const theirs = page(
      narrow,
      large,
      fields(todo),
      columns(`${header("Todo", "title")}, ${header("Status", "status")}`),
      fields(`${title}, ${status}, ${priority}`),
      false,
    );
    const ours = page(
      wide,
      small,
      fields(`${title}, ${status}, ${priority}, ${due}`),
      columns(
        `${header("Title", "title")}, ${header("Status", "status")}, ${header("Priority", "priority")}, ${header("Due date", "dueDate")}`,
      ),
      fields(`${title}, ${status}, ${priority}, ${due}`),
      true,
    );
    const expected = page(
      narrow,
      large,
      fields(`${todo}, ${due}`),
      columns(
        `${header("Todo", "title")}, ${header("Status", "status")}, ${header("Due date", "dueDate")}`,
      ),
      fields(`${title}, ${status}, ${priority}, ${due}`),
      false,
    );
    const result = merge(base, theirs, ours);
    expectMerged(result, expected);
    if (result.kind !== "merged") return;
    // The kept edits name theirs' changes: both class strings, the create fields' title entry
    // relabelled and the two after it removed, the changed and removed columns, and the removed
    // titleHref.
    const changes = result.kept.map((row) => row.change).sort();
    expect(changes).toEqual([
      "changed",
      "changed",
      "changed",
      "changed",
      "removed",
      "removed",
      "removed",
      "removed",
    ]);
    // Every theirs region resolves in both trees.
    const theirsNode = view(theirs);
    for (const region of result.regions) {
      expect(nodeAtPath(result.node, region.merged)).toBeDefined();
      if (region.from === "theirs")
        expect(nodeAtPath(result.node, region.merged)!.id).toBe(
          nodeAtPath(theirsNode, region.theirs)!.id,
        );
    }
    // A second field add on the merged code, from the same base, merges again.
    const second = page(
      wide,
      small,
      fields(
        `${title}, ${status}, ${priority}, ${due}, { name: "done", label: "Done", input: "checkbox" }`,
      ),
      columns(
        `${header("Title", "title")}, ${header("Status", "status")}, ${header("Priority", "priority")}, ${header("Due date", "dueDate")}`,
      ),
      fields(`${title}, ${status}, ${priority}, ${due}`),
      true,
    );
    const again = mergeNfTreesV1(view(ours), result.node, view(second));
    expectMerged(
      again,
      page(
        narrow,
        large,
        fields(`${todo}, ${due}, { name: "done", label: "Done", input: "checkbox" }`),
        columns(
          `${header("Todo", "title")}, ${header("Status", "status")}, ${header("Due date", "dueDate")}`,
        ),
        fields(`${title}, ${status}, ${priority}, ${due}`),
        false,
      ),
    );
  });

  it("pairs a gap's items only when they share content, so a change lands on no unrelated entry", () => {
    const base = `return <List columns={[{ header: "Title", key: "title" }, { header: "Status", key: "status" }]} />;`;
    // The hand edit swaps both columns and relabels them; the update widens the title column.
    const swapped = merge(
      base,
      `return <List columns={[{ header: "State", key: "status" }, { header: "Todo", key: "title" }]} />;`,
      `return <List columns={[{ header: "Title", key: "title", width: 1 }, { header: "Status", key: "status" }]} />;`,
    );
    expect(swapped.kind).toBe("conflict");
    // The hand edit replaces the Status column; the update changes it.
    const replaced = merge(
      base,
      `return <List columns={[{ header: "Title", key: "title" }, { header: "Owner", key: "owner" }]} />;`,
      `return <List columns={[{ header: "Title", key: "title" }, { header: "Status", key: "status", sortable: true }]} />;`,
    );
    expect(replaced.kind === "conflict" && replaced.conflicts[0]!.reason).toBe("overlapping");
    // An entry whose identifying key the hand edit changed is another entry, though half of it agrees.
    const rekeyed = merge(
      `return <List columns={[{ key: "status", header: "Status" }]} />;`,
      `return <List columns={[{ key: "owner", header: "Status" }]} />;`,
      `return <List columns={[{ key: "status", header: "State" }]} />;`,
    );
    expect(rekeyed.kind).toBe("conflict");
    // So is an element of one component whose key-like attribute differs.
    const renamed = merge(
      `return <div><Form name="a" /></div>;`,
      `return <div><Form name="b" /></div>;`,
      `return <div><Form name="a" dialog /></div>;`,
    );
    expect(renamed.kind).toBe("conflict");
    // An entry relabelled by hand still pairs through its key, so the update's change merges into it.
    expectMerged(
      merge(
        base,
        `return <List columns={[{ header: "Todo", key: "title" }, { header: "Status", key: "status" }]} />;`,
        `return <List columns={[{ header: "Title", key: "title", width: 1 }, { header: "Status", key: "status" }]} />;`,
      ),
      `return <List columns={[{ header: "Todo", key: "title", width: 1 }, { header: "Status", key: "status" }]} />;`,
    );
  });

  it("refuses an item both sides add at different places, and two added items of one name", () => {
    const twice = merge(
      `return ["a", "b", "c"];`,
      `return ["a", "d", "b", "c"];`,
      `return ["a", "b", "c", "d"];`,
    );
    expect(twice.kind === "conflict" && twice.conflicts[0]!.reason).toBe("added-twice");
    // A hand edit replaces an item with the one the update appends.
    const replaced = merge(
      `return ["a", "b", "c"];`,
      `return ["a", "b", "d"];`,
      `return ["a", "b", "c", "d"];`,
    );
    expect(replaced.kind === "conflict" && replaced.conflicts[0]!.reason).toBe("added-twice");
    // A spread keeps the attributes from aligning by name: two added `x` still conflict.
    const named = merge(
      `const extra = {}; return <List {...extra} a={1} />;`,
      `const extra = {}; return <List {...extra} x={1} a={1} />;`,
      `const extra = {}; return <List {...extra} a={1} x={2} />;`,
    );
    expect(named.kind === "conflict" && named.conflicts[0]!.reason).toBe("added-twice");
    // Different items added at different places merge.
    expectMerged(
      merge(
        `return ["a", "b", "c"];`,
        `return ["a", "d", "b", "c"];`,
        `return ["a", "b", "c", "e"];`,
      ),
      `return ["a", "d", "b", "c", "e"];`,
    );
  });

  it("merges the sol medium tracker trace: hand edits around the header, a field add inside it", () => {
    // Run 20261126T051044864Z-19f5d7, default.tracker.1: the CollectionPage root as filled, the
    // hand edit of call 7 (main and h1 classes, a nav before the title, the list wrapped in a
    // section, a footer), and the fill after `collection.field.add` insuranceValue.
    const field = (name: string, label: string, input: string) =>
      `{ name: "${name}", label: "${label}", input: "${input}", required: true }`;
    const fields = [
      field("name", "Name", "text"),
      field("serialNumber", "Serial number", "text"),
      field("purchaseDate", "Purchase date", "date"),
      field("dailyRate", "Daily rate", "number"),
    ];
    const insurance = `{ name: "insuranceValue", label: "Insurance value", input: "number" }`;
    const nav = `<nav class="mb-8 flex items-center justify-between border-b border-border pb-5" aria-label="Main navigation"><a href="/" class="flex items-center gap-3 font-semibold tracking-tight">Rental house</a><span class="text-xs uppercase">Inventory workspace</span></nav>`;
    const page = (o: {
      main: string;
      h1: string;
      fields: readonly string[];
      nav?: boolean;
      section?: boolean;
    }) => `return (
    <main class="${o.main}">${o.nav === true ? `\n      ${nav}` : ""}
      <title>
        {"Equipment"}
      </title>
      <header class="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h1 class="${o.h1}">
          Equipment
        </h1>
        <div class="flex flex-wrap items-center gap-2 empty:hidden">
          <Form dialog fields={[${o.fields.join(", ")}]} multiline={[]} label="Add equipment" />
        </div>
        <p class="w-full text-muted-foreground">
          Your rental inventory, ready for the next production.
        </p>
      </header>
${
  o.section === true
    ? `      <section class="overflow-x-auto rounded-lg border border-border bg-card p-5 shadow-sm" aria-label="Equipment inventory"><List pathname={href} /></section>
      <footer class="flex justify-between text-xs text-muted-foreground"><span>RENTAL INVENTORY</span><span>Manage each item using its row actions.</span></footer>`
    : `      <List pathname={href} />`
}
    </main>
  );`;
    const wide = "mx-auto grid w-full max-w-7xl grid-cols-1 gap-6 px-4 py-8 sm:px-6",
      wider = "mx-auto grid w-full max-w-[1440px] grid-cols-1 gap-8 px-5 pb-16 pt-6 sm:px-10",
      small = "min-w-0 truncate text-2xl font-semibold tracking-tight",
      large = "min-w-0 truncate text-4xl font-semibold tracking-tight";
    const base = page({ main: wide, h1: small, fields });
    const theirs = page({ main: wider, h1: large, fields, nav: true, section: true });
    const ours = page({ main: wide, h1: small, fields: [...fields, insurance] });
    expectMerged(
      merge(base, theirs, ours),
      page({ main: wider, h1: large, fields: [...fields, insurance], nav: true, section: true }),
    );
  });

  it("descends into one element when the sides change different children or attributes", () => {
    const base = `return <header class="h"><h1 class="a">T</h1><div><Form f={[1]} /></div><p>d</p></header>;`;
    // Different children: theirs the h1, ours the form inside the div.
    expectMerged(
      merge(base, base.replace(`class="a"`, `class="b"`), base.replace("[1]", "[1, 2]")),
      base.replace(`class="a"`, `class="b"`).replace("[1]", "[1, 2]"),
    );
    // The same, with theirs also inserting and wrapping siblings, so its gap is longer than the base's.
    const wrapped = base
      .replace(`<h1 class="a">`, `<nav>n</nav><h1 class="b">`)
      .replace("<p>d</p>", "<section><p>d</p></section><footer>f</footer>");
    expectMerged(
      merge(base, wrapped, base.replace("[1]", "[1, 2]")),
      wrapped.replace("[1]", "[1, 2]"),
    );
    // Different attributes of one element.
    expectMerged(
      merge(
        base,
        base.replace(`class="h"`, `class="g"`),
        base.replace(`<header `, `<header id="x" `),
      ),
      base.replace(`<header class="h"`, `<header id="x" class="g"`),
    );
    // An attribute on one side, a child on the other.
    expectMerged(
      merge(base, base.replace(`class="h"`, `class="g"`), base.replace("[1]", "[1, 2]")),
      base.replace(`class="h"`, `class="g"`).replace("[1]", "[1, 2]"),
    );
    // The same child changed on both sides still conflicts.
    const same = merge(
      base,
      base.replace(`class="a"`, `class="b"`),
      base.replace(`class="a"`, `class="c"`),
    );
    expect(same.kind === "conflict" && same.conflicts[0]!.reason).toBe("both-changed");
  });

  it("merges changes separated only by whitespace text children", () => {
    const base = `return <div><h1 class="a">T</h1> <p class="b">x</p> <span>s</span></div>;`;
    expectMerged(
      merge(base, base.replace(`class="a"`, `class="c"`), base.replace(`class="b"`, `class="d"`)),
      `return <div><h1 class="c">T</h1> <p class="d">x</p> <span>s</span></div>;`,
    );
    // Theirs also adds a sibling and its whitespace: the changed h1 still pairs.
    expectMerged(
      merge(
        base,
        base.replace(`<h1 class="a">`, `<b>new</b> <h1 class="c">`),
        base.replace(`class="b"`, `class="d"`),
      ),
      `return <div><b>new</b> <h1 class="c">T</h1> <p class="d">x</p> <span>s</span></div>;`,
    );
  });

  it("pairs a changed child across a longer gap only when it is unambiguous and in order", () => {
    const base = `return <div><p class="a">x</p><List /></div>;`;
    const ours = base.replace(`class="a"`, `class="a" id="o"`);
    // Theirs wraps the paragraph in a section: the wrapper is not the paragraph, so ours' change
    // conflicts with the replaced range.
    const wrapped = merge(
      base,
      `return <div><section><p class="a">x</p></section><b /><i /></div>;`,
      ours,
    );
    expect(wrapped.kind === "conflict" && wrapped.conflicts[0]!.reason).toBe("overlapping");
    // Theirs puts a near copy before the changed paragraph: two candidates, so neither pairs.
    const twin = merge(base, `return <div><p class="z">x</p><p class="b">x</p><b /></div>;`, ours);
    expect(twin.kind === "conflict" && twin.conflicts[0]!.reason).toBe("overlapping");
    // Theirs moves a changed item past another: a reordered gap pairs nothing.
    const moved = merge(
      `return <div><p class="a">x</p><p class="c">y</p><List /></div>;`,
      `return <div><p class="d">y</p><p class="b">x</p><b /><i /></div>;`,
      `return <div><p class="a">x</p><p class="c" id="o">y</p><List /></div>;`,
    );
    expect(moved.kind === "conflict" && moved.conflicts[0]!.reason).toBe("overlapping");
    // The same swap in a gap of equal length: position would pair each paragraph with the other
    // and put ours' `id` on the wrong one.
    const swapped = merge(
      `return <div><p class="a">x</p><p class="c">y</p></div>;`,
      `return <div><p class="d">y</p><p class="b">x</p></div>;`,
      `return <div><p class="a">x</p><p class="c" id="o">y</p></div>;`,
    );
    expect(swapped.kind === "conflict" && swapped.conflicts[0]!.reason).toBe("overlapping");
    // Review findings, each a merge that put ours' change on the wrong node. Whitespace text and
    // repeated children are no shared content: a list whose items theirs all replaced is another list.
    const spaced = merge(
      `return <main><ul class="l"> <li>a</li> <li>b</li> </ul></main>;`,
      `return <main><nav>n</nav><ul class="m"> <li>c</li> <li>d</li> </ul></main>;`,
      `return <main><ul class="l"> <li class="o">a</li> <li>b</li> </ul></main>;`,
    );
    expect(spaced.kind).toBe("conflict");
    const repeated = merge(
      `return <main><p class="a"><br /><br /><br />x</p></main>;`,
      `return <main><nav>n</nav><p class="b"><br /><br />y</p></main>;`,
      `return <main><p class="a" id="o"><br /><br /><br />x</p></main>;`,
    );
    expect(repeated.kind).toBe("conflict");
    // Between anchors, position alone pairs nothing: not a footer with the div it replaced, nor
    // a paragraph that resembles two base paragraphs with one of them.
    const between = merge(
      `return <main><h1 class="t">T</h1><div class="q">y</div></main>;`,
      `return <main><nav>n</nav><h1 class="t2">T</h1><div class="footer">f</div></main>;`,
      `return <main><h1 class="t">T</h1><div class="q" id="o">y</div></main>;`,
    );
    expect(between.kind).toBe("conflict");
    const ambiguous = merge(
      `return <main><p class="a">x</p><h1 class="t">T</h1><p class="a">y</p></main>;`,
      `return <main><h1 class="t2">T</h1><p class="a">z</p></main>;`,
      `return <main><p class="a">x</p><h1 class="t">T</h1><p class="a" id="o">y</p></main>;`,
    );
    expect(ambiguous.kind).toBe("conflict");
    // A wrapper of the same tag is not the element it wraps.
    const sameTag = merge(
      `return <main><div class="x">a</div></main>;`,
      `return <main><nav>n</nav><div class="x"><div class="x">a</div></div></main>;`,
      `return <main><div class="x" id="o">a</div></main>;`,
    );
    expect(sameTag.kind).toBe("conflict");
    // A changed paragraph after a new one pairs with its base, not with the new one before it.
    expectMerged(
      merge(base, `return <div><p class="z">new</p><p class="b">x</p><List /></div>;`, ours),
      `return <div><p class="z">new</p><p class="b" id="o">x</p><List /></div>;`,
    );
  });

  it("pairs items of an equal run by position only when each is recognizably its base item", () => {
    // The hand edit replaces the create form with an unrelated one that keeps its label; the
    // update relabels it. Position and kind alone would put the new label on the other form.
    const replaced = merge(
      `return <div><Form dialog fields={[1]} label="Add task" /><List /></div>;`,
      `return <div><Form fields={[7, 8]} label="Add task" mode="inline" /><List /></div>;`,
      `return <div><Form dialog fields={[1]} label="Add todo" /><List /></div>;`,
    );
    expect(replaced.kind === "conflict" && replaced.conflicts[0]!.reason).toBe("overlapping");
    // A swap across unchanged siblings leaves two runs of one item each: each moved item is its
    // base twin elsewhere, not a change of the item at its position.
    const across = merge(
      `return <div><p class="t">alpha</p><hr /><br /><p class="t">beta</p></div>;`,
      `return <div><p class="t">beta</p><hr /><br /><p class="t">alpha</p></div>;`,
      `return <div><p class="t" id="o">alpha</p><hr /><br /><p class="t">beta</p></div>;`,
    );
    expect(across.kind).toBe("conflict");
    // The same with both moved items restyled.
    const restyled = merge(
      `return <div><p class="t" title="a">alpha</p><hr /><br /><p class="t" title="b">beta</p></div>;`,
      `return <div><p class="u" title="b">beta</p><hr /><br /><p class="u" title="a">alpha</p></div>;`,
      `return <div><p class="t" title="a" id="o">alpha</p><hr /><br /><p class="t" title="b">beta</p></div>;`,
    );
    expect(restyled.kind).toBe("conflict");
    // Two cards swapped and restyled: each resembles both base cards, but its own one more.
    const card = (variant: string, title: string, size = "m") =>
      `<Form class="c" size="${size}" variant="${variant}" title="${title}" />`;
    const swapped = merge(
      `return <div>${card("v", "Alpha")}${card("v", "Beta")}</div>;`,
      `return <div>${card("w", "Beta")}${card("w", "Alpha")}</div>;`,
      `return <div>${card("v", "Alpha", "s")}${card("v", "Beta")}</div>;`,
    );
    expect(swapped.kind === "conflict" && swapped.conflicts[0]!.reason).toBe("overlapping");
    // The same swap of object entries in an array.
    const entry = (tone: string, label: string, size = "m") =>
      `{ tone: "${tone}", icon: "x", size: "${size}", label: "${label}" }`;
    const entries = merge(
      `return <List presets={[${entry("a", "Open")}, ${entry("a", "Done")}]} />;`,
      `return <List presets={[${entry("b", "Done")}, ${entry("b", "Open")}]} />;`,
      `return <List presets={[${entry("a", "Open", "s")}, ${entry("a", "Done")}]} />;`,
    );
    expect(entries.kind).toBe("conflict");
    // An object entry replaced by a copy of its unchanged neighbour is that neighbour, not a change.
    const copied = merge(
      `return <List presets={[${entry("a", "Open")}, ${entry("a", "Done")}, 0]} />;`,
      `return <List presets={[${entry("a", "Done")}, ${entry("a", "Done")}, 0]} />;`,
      `return <List presets={[${entry("a", "Open", "s")}, ${entry("a", "Done")}, 0]} />;`,
    );
    expect(copied.kind).toBe("conflict");
    // Edits in place still pair: a restyled card, a relabelled one of several like siblings, a
    // list whose columns the hand edit relabelled and cut and whose other props it kept.
    expectMerged(
      merge(
        `return <div>${card("v", "Alpha")}${card("v", "Beta")}</div>;`,
        `return <div>${card("w", "Alpha")}${card("v", "Beta")}</div>;`,
        `return <div>${card("v", "Alpha", "s")}${card("v", "Beta")}</div>;`,
      ),
      `return <div>${card("w", "Alpha", "s")}${card("v", "Beta")}</div>;`,
    );
    const items = (b: string, extra = "") =>
      `return <ul><li class="i">a</li><li class="i"${extra}>${b}</li><li class="i">c</li></ul>;`;
    expectMerged(merge(items("b"), items("B"), items("b", ` id="o"`)), items("B", ` id="o"`));
    const list = (columns: string, href: boolean, more = "") =>
      `return <div><h1>T</h1><List columns={[${columns}]}${href ? " titleHref={href}" : ""} rowActions={[<Form a={1}${more} />]} /></div>;`;
    expectMerged(
      merge(
        list(`{ header: "Title", key: "title" }, { header: "Status", key: "status" }, 3`, true),
        list(`{ header: "Todo", key: "title" }, 3`, false),
        list(
          `{ header: "Title", key: "title" }, { header: "Status", key: "status" }, 3`,
          true,
          " b={2}",
        ),
      ),
      list(`{ header: "Todo", key: "title" }, 3`, false, " b={2}"),
    );
  });

  it("ranks a part that is only alike below an equal one, so look-alike siblings do not tie", () => {
    // Review findings: cards whose heading and text share their classes. Counting an alike part
    // as equal made every card tie with every other, and a tie paired by position.
    const card = (c: string, title: string, d = "d") =>
      `<div class="${c}"><h2 class="t">${title}</h2><p class="${d}">${title} desc</p></div>`;
    const base = `return <main>${card("card", "Alpha")}${card("card", "Beta")}</main>;`;
    const ours = `return <main>${card("card", "Alpha", "d2")}${card("card", "Beta")}</main>;`;
    // Swapped and both restyled.
    const swapped = merge(
      base,
      `return <main>${card("card2", "Beta")}${card("card2", "Alpha")}</main>;`,
      ours,
    );
    expect(swapped.kind).toBe("conflict");
    // Alpha deleted, Beta restyled, Gamma added.
    const deleted = merge(
      base,
      `return <main>${card("card2", "Beta")}${card("card2", "Gamma")}</main>;`,
      ours,
    );
    expect(deleted.kind).toBe("conflict");
    // Alpha replaced by a restyled copy of Beta.
    const copied = merge(
      `return <main>${card("card", "Alpha")}${card("card", "Beta")}<hr /></main>;`,
      `return <main>${card("card2", "Beta")}${card("card2", "Beta")}<hr /></main>;`,
      `return <main>${card("card", "Alpha", "d2")}${card("card", "Beta")}<hr /></main>;`,
    );
    expect(copied.kind).toBe("conflict");
    // The first card deleted and the second restyled: the second still pairs.
    const beta = `return <main>${card("card", "Alpha")}${card("card", "Beta", "d2")}</main>;`;
    expectMerged(
      merge(base, `return <main>${card("card2", "Beta")}</main>;`, beta),
      `return <main>${card("card2", "Beta", "d2")}</main>;`,
    );
    // One of two near-identical items edited: its base item's look-alike is the matched one,
    // which stands for the other base item.
    const li = (second: string) =>
      `return <ul><li class="i" title="t">a</li><li class="i" ${second}>b</li></ul>;`;
    expectMerged(
      merge(li(`title="t"`), li(`title="u" data-x="1"`), li(`title="t" id="o"`)),
      li(`title="u" id="o" data-x="1"`),
    );
  });

  it("pairs a restyled twin and an element nested in a like one", () => {
    // Re-review findings, both merged before: the base twin's look-alike is its matched copy, and
    // an outer `<div class="row">` is no wrapper of the like one it holds.
    expectMerged(
      merge(
        `return <div><h2 class="a">z</h2><h2 class="a">z</h2></div>;`,
        `return <div><h2 class="b">z</h2><h2 class="a">z</h2></div>;`,
        `return <div><h2 class="a" id="o">z</h2><h2 class="a">z</h2></div>;`,
      ),
      `return <div><h2 class="b" id="o">z</h2><h2 class="a">z</h2></div>;`,
    );
    const row = (fields: string, hint = "") =>
      `return <main><div class="row"><div class="row"><Form fields={[${fields}]} /></div>${hint}</div></main>;`;
    expectMerged(merge(row("1"), row("1", "<p>hint</p>"), row("1, 2")), row("1, 2", "<p>hint</p>"));
  });

  it("refuses an update that replaces a list the hand edit changed", () => {
    const base = `return <List columns={[{ header: "Title", key: "title" }]} />;`;
    const theirs = `return <List columns={[{ header: "Todo", key: "title" }]} />;`;
    const ours = `return <List columns={[{ header: "Name", key: "name" }]} />;`;
    const result = merge(base, theirs, ours);
    expect(result.kind).toBe("conflict");
  });
});
