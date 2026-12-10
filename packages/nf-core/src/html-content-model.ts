// The HTML nesting an edit that places an element must not break: a small fixed table over
// intrinsic tags, not the whole HTML content model. Callers (the classifier, NF authoring, an editor) apply
// it as policy; NF operations do not. Solid builds an element's DOM by parsing its template as
// HTML, so some invalid nestings do not survive: the parser closes a `<p>` where a block starts,
// closes an `<li>` where another starts, drops a `<form>` inside a form, drops a table part
// outside a table and moves other content out of one. Other rules only keep the result valid
// HTML: inline-only parents (`span`, headings, `label`, `button`) parse a block inside as
// written, and so do interactive elements nested in `a` or `button`. Any pair the table does not
// list is allowed, so a tag it does not know (a custom element, `svg`) is never refused. A
// component tag is outside the table: a caller that knows what a component renders (catalog
// `CATALOG_COMPONENT_ROOTS`: `rootTag` for the element it becomes, `childrenTag` for where its
// children land) passes that tag. `a` is transparent in HTML (its parent's model applies); the
// table does not follow that through.

/** Elements whose content is phrasing only. */
const PHRASING_PARENTS: ReadonlySet<string> = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "pre",
  "span",
  "label",
  "button",
  "strong",
  "em",
  "small",
  "b",
  "i",
  "u",
  "s",
  "code",
  "abbr",
  "cite",
  "q",
  "sub",
  "sup",
  "mark",
  "time",
  "kbd",
  "samp",
  "var",
  "dfn",
  "data",
  "bdi",
  "bdo",
]);

/** Flow elements that are not phrasing content. */
const BLOCKS: ReadonlySet<string> = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "dd",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "legend",
  "li",
  "main",
  "menu",
  "nav",
  "ol",
  "p",
  "pre",
  "search",
  "section",
  "summary",
  "table",
  "caption",
  "colgroup",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "ul",
]);

/** Elements that may not hold interactive content. */
const INTERACTIVE_PARENTS: ReadonlySet<string> = new Set(["a", "button"]);

/**
 * Interactive content, by tag alone: `audio` and `video` are interactive only with `controls` and
 * are left out; `input` and `label` are listed whatever their attributes.
 */
const INTERACTIVE: ReadonlySet<string> = new Set([
  "a",
  "button",
  "details",
  "embed",
  "iframe",
  "input",
  "label",
  "select",
  "textarea",
]);

/** Elements that have no content. */
const VOIDS: ReadonlySet<string> = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

/** Elements whose content is text only: an element inside is text, or is not parsed as written. */
const TEXT_ONLY: ReadonlySet<string> = new Set(["textarea", "title", "script", "style"]);

const TABLE_PARTS = ["caption", "colgroup", "thead", "tbody", "tfoot", "tr"];

/** Parents that hold only these children; `parsed`: the HTML parser drops or moves any other. */
const ONLY_CHILDREN: ReadonlyMap<
  string,
  { readonly children: readonly string[]; readonly parsed: boolean }
> = new Map([
  ["table", { children: TABLE_PARTS, parsed: true }],
  ["thead", { children: ["tr"], parsed: true }],
  ["tbody", { children: ["tr"], parsed: true }],
  ["tfoot", { children: ["tr"], parsed: true }],
  ["tr", { children: ["td", "th"], parsed: true }],
  ["colgroup", { children: ["col"], parsed: true }],
  ["select", { children: ["option", "optgroup"], parsed: false }],
  ["optgroup", { children: ["option"], parsed: false }],
  ["ul", { children: ["li"], parsed: false }],
  ["ol", { children: ["li"], parsed: false }],
  ["menu", { children: ["li"], parsed: false }],
  ["dl", { children: ["dt", "dd", "div"], parsed: false }],
]);

/** Children that belong directly in one of these parents; `parsed`: the HTML parser moves or drops the tag anywhere else. */
const ONLY_PARENTS: ReadonlyMap<
  string,
  { readonly parents: readonly string[]; readonly parsed: boolean }
> = new Map([
  ["td", { parents: ["tr"], parsed: true }],
  ["th", { parents: ["tr"], parsed: true }],
  ["tr", { parents: ["table", "thead", "tbody", "tfoot"], parsed: true }],
  ["caption", { parents: ["table"], parsed: true }],
  ["colgroup", { parents: ["table"], parsed: true }],
  ["thead", { parents: ["table"], parsed: true }],
  ["tbody", { parents: ["table"], parsed: true }],
  ["tfoot", { parents: ["table"], parsed: true }],
  ["col", { parents: ["colgroup"], parsed: true }],
  ["li", { parents: ["ul", "ol", "menu"], parsed: false }],
  ["option", { parents: ["select", "optgroup", "datalist"], parsed: false }],
  ["optgroup", { parents: ["select"], parsed: false }],
  ["dt", { parents: ["dl"], parsed: false }],
  ["dd", { parents: ["dl"], parsed: false }],
]);

/** Whether an intrinsic `<tag>` can hold elements: every tag but a void (`img`, `input`, …) or text-only one (`textarea`, …). */
export function intrinsicHoldsContent(tag: string): boolean {
  return !VOIDS.has(tag) && !TEXT_ONLY.has(tag);
}

export type ContentModelVerdict =
  | { readonly kind: "allowed" }
  | { readonly kind: "refused"; readonly reason: string };

const ALLOWED: ContentModelVerdict = Object.freeze({ kind: "allowed" });
const refused = (reason: string): ContentModelVerdict => ({ kind: "refused", reason });
const tags = (names: readonly string[]): string => names.map((name) => `<${name}>`).join(", ");
/** `a <div>`, `an <a>`: the article by the tag's first letter (`u` reads "you": `a <ul>`). */
const one = (name: string): string => `${/^[aeio]/u.test(name) ? "an" : "a"} <${name}>`;

/**
 * The rules that bind every descendant of `ancestor`, not only its children: phrasing-only
 * content, no interactive element inside `a` or `button`, and no form inside a form. Placing an
 * element asks this of each intrinsic element around the destination for the placed element, and
 * of the destination and each element around it for each intrinsic element inside the placed one.
 */
export function intrinsicDescendantModel(
  ancestor: string,
  descendant: string,
): ContentModelVerdict {
  if (ancestor === "form" && descendant === "form")
    return refused("the HTML parser drops a <form> inside a <form>");
  if (INTERACTIVE_PARENTS.has(ancestor) && INTERACTIVE.has(descendant)) {
    return refused(`${one(ancestor)} may not hold an interactive element such as <${descendant}>`);
  }
  if (PHRASING_PARENTS.has(ancestor) && BLOCKS.has(descendant)) {
    return refused(
      ancestor === "p"
        ? `the HTML parser ends a <p> where a block starts, so <${descendant}> would land after it`
        : `${one(ancestor)} may hold only inline content, and <${descendant}> is a block`,
    );
  }
  return ALLOWED;
}

/**
 * The rules of an intrinsic `<parent>` that refuse a child whose tag is unknown (a component that
 * may render any element): no content, text only, or only certain children.
 */
export function intrinsicParentModel(parent: string): ContentModelVerdict {
  if (VOIDS.has(parent)) return refused(`${one(parent)} holds no content`);
  if (TEXT_ONLY.has(parent)) return refused(`${one(parent)} holds only text`);
  const only = ONLY_CHILDREN.get(parent);
  return only === undefined ? ALLOWED : refused(`${one(parent)} holds only ${tags(only.children)}`);
}

/**
 * Whether an intrinsic `<child>` may be a child of an intrinsic `<parent>`: every rule of the
 * table, `intrinsicDescendantModel`'s included; `reason` is one clause. `grandparent`, the
 * parent's own intrinsic parent, decides a `<dt>` or `<dd>` in a `<div>`, which belongs in a
 * `<dl>`. Placing an element asks this of its destination parent.
 */
export function intrinsicContentModel(
  parent: string,
  child: string,
  grandparent?: string,
): ContentModelVerdict {
  if (VOIDS.has(parent)) return refused(`${one(parent)} holds no content`);
  if (TEXT_ONLY.has(parent)) return refused(`${one(parent)} holds only text`);
  const only = ONLY_CHILDREN.get(parent);
  if (only !== undefined && !only.children.includes(child)) {
    return refused(
      `${one(parent)} holds only ${tags(only.children)}${only.parsed ? ", and the HTML parser moves anything else out" : ""}`,
    );
  }
  if (parent === "li" && child === "li")
    return refused(
      "the HTML parser ends an <li> where another starts, so the new one would land after it",
    );
  const place = ONLY_PARENTS.get(child);
  const inDiv = (child === "dt" || child === "dd") && parent === "div" && grandparent === "dl";
  if (place !== undefined && !place.parents.includes(parent) && !inDiv) {
    return refused(
      `${one(child)} belongs directly in ${tags(place.parents)}${child === "dt" || child === "dd" ? " (or a <div> in one)" : ""}` +
        `${place.parsed ? ", and the HTML parser moves or drops it anywhere else" : ""}`,
    );
  }
  return intrinsicDescendantModel(parent, child);
}
