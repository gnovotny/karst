/** Menu link candidates over a project's route table, and the one navigation a page link joins. */
import {
  forEachChild,
  mapChildren,
  moduleStatements,
  nodeAtPath,
  someChild,
  type NormNode,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import {
  ArrayLit,
  Attr,
  Element,
  Fragment,
  JsxText,
  ObjectLit,
  Prop,
  SpreadAttr,
  StrLit,
} from "@karst/nf-core/nodes";
import type { NormFile } from "../project";
import { keyedProperty, nfFileRoutePageRowsV1, nfRouteTablesV1 } from "./routes";
import { routeFullPathV1, routeMatchPathV1 } from "./route-paths";
import { withChildren } from "./tree";
import type { NfFragmentNodeV1, NfNodeHandleV1, NfOperationV1 } from "./types";

/**
 * Route rows the link readers take: under file pages, the page files' rows (a page is a leaf with
 * its default-export component, a layout has children); otherwise the one route table's rows
 * (`nfRouteTablesV1`). Undefined without exactly one route table, or with one it does not read.
 */
function linkRows(
  files: readonly NormFile[],
  routing: RoutingConfigurationV1 | undefined,
):
  | readonly { readonly fullPath: string; readonly hasComponent: boolean; readonly leaf: boolean }[]
  | undefined {
  if (routing?.pages === "files") {
    return nfFileRoutePageRowsV1(files, routing).map((row) => ({
      fullPath: row.fullPath,
      hasComponent: true,
      leaf: row.role === "page",
    }));
  }
  const tables = nfRouteTablesV1(files.map((file) => ({ root: file.nf, imports: file.imports })));
  return tables !== "unread" && tables.length === 1 ? tables[0]!.table.rows : undefined;
}

/**
 * Full paths a menu may link to, in table order with a page's sub-pages right after it: leaf route
 * rows with a component, without a `:param` or `*` segment. A project with neither a table nor a
 * Router lists `/`: its entry renders on every path. More than one
 * route table, or one route operations do not read, lists nothing; route operations refuse that
 * project. Under file pages (`routing`) the page files are the rows, in manifest order.
 */
export function nfRouteLinkPathsV1(
  files: readonly NormFile[],
  routing?: RoutingConfigurationV1,
): readonly string[] {
  const rows = linkRows(files, routing);
  if (rows === undefined) {
    const tables = nfRouteTablesV1(files.map((file) => ({ root: file.nf, imports: file.imports })));
    return tables === "unread" || tables.length > 0 ? [] : ["/"];
  }
  // The Router matches static segments case-insensitively, so the first of equal patterns stands for all.
  const paths = new Map<string, string>();
  for (const row of rows) {
    if (
      !row.hasComponent ||
      !row.leaf ||
      row.fullPath.split("/").some((segment) => /^[:*]/u.test(segment))
    )
      continue;
    const pattern = routeMatchPathV1(row.fullPath);
    if (!paths.has(pattern)) paths.set(pattern, row.fullPath);
  }
  // A page's sub-pages follow it, where its first sub-page or it stands (`/tasks`, `/tasks/all`).
  const patterns = [...paths.keys()];
  const root = (pattern: string) =>
    patterns
      .filter((other) => other !== "/" && (pattern === other || pattern.startsWith(`${other}/`)))
      .sort((left, right) => left.length - right.length)[0] ?? pattern;
  const first = new Map<string, number>();
  patterns.forEach((pattern, index) => {
    if (!first.has(root(pattern))) first.set(root(pattern), index);
  });
  const rank = (pattern: string) => [first.get(root(pattern))!, root(pattern) === pattern ? 0 : 1];
  return patterns
    .map((pattern, index) => ({ pattern, index, rank: rank(pattern) }))
    .sort(
      (left, right) =>
        left.rank[0]! - right.rank[0]! ||
        left.rank[1]! - right.rank[1]! ||
        left.index - right.index,
    )
    .map((row) => paths.get(row.pattern)!);
}

/**
 * Full paths a row link may open with a row's id, in table order: leaf route rows with a component
 * and exactly one `:param` segment and no `*` segment, such as `/cook/:id`. More than one routes
 * table, or none, lists nothing. Under file pages (`routing`) the page files are the rows.
 */
export function nfRouteParamPathsV1(
  files: readonly NormFile[],
  routing?: RoutingConfigurationV1,
): readonly string[] {
  const rows = linkRows(files, routing);
  if (rows === undefined) return [];
  const paths = new Map<string, string>();
  for (const row of rows) {
    const segments = row.fullPath.split("/");
    if (
      !row.hasComponent ||
      !row.leaf ||
      segments.some((segment) => segment.startsWith("*")) ||
      segments.filter((segment) => segment.startsWith(":")).length !== 1
    )
      continue;
    const pattern = routeMatchPathV1(row.fullPath);
    if (!paths.has(pattern)) paths.set(pattern, row.fullPath);
  }
  // A page's sub-pages follow it, where its first sub-page or it stands (`/tasks`, `/tasks/all`).
  const patterns = [...paths.keys()];
  const root = (pattern: string) =>
    patterns
      .filter((other) => other !== "/" && (pattern === other || pattern.startsWith(`${other}/`)))
      .sort((left, right) => left.length - right.length)[0] ?? pattern;
  const first = new Map<string, number>();
  patterns.forEach((pattern, index) => {
    if (!first.has(root(pattern))) first.set(root(pattern), index);
  });
  const rank = (pattern: string) => [first.get(root(pattern))!, root(pattern) === pattern ? 0 : 1];
  return patterns
    .map((pattern, index) => ({ pattern, index, rank: rank(pattern) }))
    .sort(
      (left, right) =>
        left.rank[0]! - right.rank[0]! ||
        left.rank[1]! - right.rank[1]! ||
        left.index - right.index,
    )
    .map((row) => paths.get(row.pattern)!);
}

/**
 * The one hand-written navigation of a project (`nfRouteNavV1`). `links`: an intrinsic element or
 * fragment whose content is two or more sibling `<a>`/`<A>` links (or one, in a `<nav>`), each with
 * a string literal `href`; `array`:
 * an array literal of two or more object literals, each with a string literal `href` and a string literal
 * `label` property (the first other string literal property of the last item). `items` are the
 * links or objects in order, `hrefs` their hrefs, `labels` their labels: a link's text content,
 * an object's `label` string literal, undefined for any other.
 */
export type NfRouteNavV1 =
  | { readonly kind: "none" }
  | {
      readonly kind: "ambiguous";
      readonly reason: "several" | "conditional" | "computed" | "text";
      /** The modules holding the candidates, or the unreadable links of `reason`. */
      readonly paths: readonly string[];
    }
  | {
      readonly kind: "links";
      readonly container: NfNodeHandleV1;
      readonly items: readonly NfNodeHandleV1[];
      readonly hrefs: readonly string[];
      readonly labels: readonly (string | undefined)[];
    }
  | {
      readonly kind: "array";
      readonly array: NfNodeHandleV1;
      readonly items: readonly NfNodeHandleV1[];
      readonly hrefs: readonly string[];
      readonly labels: readonly (string | undefined)[];
      readonly label: string;
    };

type Reason = Extract<NfRouteNavV1, { kind: "ambiguous" }>["reason"];

const isLink = (node: NormNode): boolean =>
  Element.is(node) && (Element.tag(node) === "a" || Element.tag(node) === "A");

/** A link's string literal `href`, or undefined for a spread attribute or any other `href`. */
function linkHref(node: NormNode): string | undefined {
  if (!Element.is(node)) return undefined;
  const attrs = Element.attrs(node);
  if (attrs.some((attr) => SpreadAttr.is(attr))) return undefined;
  const href = attrs.find((attr) => Attr.is(attr) && Attr.name(attr) === "href");
  const value = href !== undefined && Attr.is(href) ? Attr.value(href) : undefined;
  return value !== undefined && StrLit.is(value) ? StrLit.value(value) : undefined;
}

/** A link's content when it is text only, as it renders (whitespace runs one space); undefined otherwise. */
function linkText(node: NormNode): string | undefined {
  if (!Element.is(node)) return undefined;
  const content = Element.content(node);
  return content.length > 0 && content.every((child) => JsxText.is(child))
    ? content
        .map((child) => JsxText.text(child))
        .join("")
        .replace(/\s+/gu, " ")
        .trim()
    : undefined;
}

/** An array item's string literal property `key`, or undefined. */
function itemString(node: NormNode, key: string): string | undefined {
  if (!ObjectLit.is(node)) return undefined;
  const value = ObjectLit.properties(node)
    .map(keyedProperty)
    .find((prop) => prop?.key === key)?.value;
  return value !== undefined && StrLit.is(value) ? StrLit.value(value) : undefined;
}

/** An array item's string literal `href`, or undefined. */
const itemHref = (node: NormNode): string | undefined => itemString(node, "href");

const holdsKeyedHref = (node: NormNode): boolean =>
  ObjectLit.is(node) &&
  ObjectLit.properties(node).some((prop) => keyedProperty(prop)?.key === "href");

/**
 * The navigation a page link goes into when no layout's menu takes it: the one element or array
 * literal of the project whose links name known pages (`nfRouteLinkPathsV1`), with node handles of
 * the observed modules. A candidate holds at least one link to a known page; its other links may
 * name any static URL. Only a `<nav>`, or an element or array holding two or more links or `href`
 * items, is considered: a single link elsewhere (a logo, an inline link, a button) is not
 * navigation. An element whose other content holds a link to a known page (`{cond && <A …/>}`,
 * `<Show>`) is `conditional`; one with text beside its links is `text`. A link or item beside a
 * known one whose `href` is not a string literal, links or items whose `href`s
 * are all unknown with one not a string literal, an item that is not an object literal, an array
 * whose last item has no string label, and an `AppNav` from `karst/catalog` whose `items` is not
 * an array literal are `computed`; two candidates are `several`. Each is `ambiguous`, which no
 * link may join; its `paths` are the modules holding the reported reason. Two or more links or
 * items whose string literal `href`s all name one URL (inline links in a sentence, placeholder
 * tabs) count only when no other candidate exists; beside one they are left out, whatever they
 * would be. `skip(path, statement)`
 * leaves out a module statement, such as a clean template instance's code, whose navigation its
 * instance update edits instead.
 */
export function nfRouteNavV1(
  files: readonly NormFile[],
  routing?: RoutingConfigurationV1,
  skip: (path: string, statement: number) => boolean = () => false,
): NfRouteNavV1 {
  const known = new Set(nfRouteLinkPathsV1(files, routing).map(routeMatchPathV1));
  const isKnown = (href: string | undefined) =>
    href !== undefined &&
    href.startsWith("/") &&
    known.has(routeMatchPathV1(routeFullPathV1("", href)));
  /** Two or more hrefs that all name one URL: inline links or placeholder tabs. */
  const oneUrl = (hrefs: readonly string[]) =>
    hrefs.length > 1 &&
    new Set(
      hrefs.map((href) =>
        href.startsWith("/") ? routeMatchPathV1(routeFullPathV1("", href)) : href,
      ),
    ).size === 1;
  const holdsKnownLink = (node: NormNode): boolean =>
    (isLink(node) && isKnown(linkHref(node))) || someChild(node, holdsKnownLink);
  // `oneUrl`: a row whose links all name one URL, which another candidate outranks.
  type Candidate = Exclude<NfRouteNavV1, { kind: "none" | "ambiguous" }> & { oneUrl?: true };
  const found: Candidate[] = [];
  const unread: {
    readonly reason: Exclude<Reason, "several">;
    readonly path: string;
    readonly oneUrl?: true;
  }[] = [];
  for (const file of files) {
    const navs = new Set(
      file.imports
        .filter((row) => row.specifier === "karst/catalog" && row.imported === "AppNav")
        .map((row) => row.local),
    );
    const handle = (node: NormNode, at: readonly number[]): NfNodeHandleV1 => ({
      kind: "node",
      path: file.path,
      id: node.id,
      occurrence: [...at],
    });
    const visit = (node: NormNode, at: readonly number[]): void => {
      if (Element.is(node) && navs.has(Element.tag(node))) {
        const items = Element.attrs(node).find(
          (attr) => Attr.is(attr) && Attr.name(attr) === "items",
        );
        if (
          Element.attrs(node).some((attr) => SpreadAttr.is(attr)) ||
          items === undefined ||
          !Attr.is(items) ||
          !ArrayLit.is(Attr.value(items))
        )
          unread.push({ reason: "computed", path: file.path });
      }
      const intrinsic = Element.is(node) && /^[a-z]/u.test(Element.tag(node));
      if (intrinsic || Fragment.is(node)) {
        const content = Element.is(node) ? Element.content(node) : Fragment.content(node);
        const slot = (index: number) =>
          Element.is(node) ? Element.contentChildSlot(node, index) : index;
        const links = content.flatMap((child, index) => (isLink(child) ? [index] : []));
        const hrefs = links.map((index) => linkHref(content[index]!));
        const computed = hrefs.some((href) => href === undefined);
        // One link outside a <nav> (a logo, an inline link, a button) is no navigation.
        const navigation =
          links.length > 1 ||
          (links.length === 1 && Element.is(node) && Element.tag(node) === "nav");
        if (navigation && computed && !hrefs.some(isKnown))
          unread.push({ reason: "computed", path: file.path });
        else if (navigation && hrefs.some(isKnown)) {
          if (computed) unread.push({ reason: "computed", path: file.path });
          else if (content.some((child, index) => !links.includes(index) && holdsKnownLink(child)))
            unread.push({ reason: "conditional", path: file.path });
          else {
            const same = oneUrl(hrefs as string[]) ? { oneUrl: true as const } : {};
            if (content.some((child) => JsxText.is(child)))
              unread.push({ reason: "text", path: file.path, ...same });
            else
              found.push({
                kind: "links",
                container: handle(node, at),
                items: links.map((index) => handle(content[index]!, [...at, slot(index)])),
                hrefs: hrefs as string[],
                labels: links.map((index) => linkText(content[index]!)),
                ...same,
              });
          }
        }
      }
      if (ArrayLit.is(node)) {
        const elements = ArrayLit.elements(node);
        const hrefs = elements.map(itemHref);
        const computed = hrefs.some((href) => href === undefined);
        const navigation = elements.filter(holdsKeyedHref).length > 1;
        if (navigation && computed && !hrefs.some(isKnown))
          unread.push({ reason: "computed", path: file.path });
        else if (navigation && hrefs.some(isKnown)) {
          const last = elements.at(-1)!;
          const label = ObjectLit.is(last)
            ? ObjectLit.properties(last)
                .map(keyedProperty)
                .find((prop) => prop !== undefined && prop.key !== "href" && StrLit.is(prop.value))
                ?.key
            : undefined;
          const same = !computed && oneUrl(hrefs as string[]) ? { oneUrl: true as const } : {};
          if (computed || label === undefined)
            unread.push({ reason: "computed", path: file.path, ...same });
          else
            found.push({
              kind: "array",
              array: handle(node, at),
              // An array literal's elements are its children.
              items: elements.map((element, index) => handle(element, [...at, index])),
              hrefs: hrefs as string[],
              labels: elements.map((element) => itemString(element, label)),
              label,
              ...same,
            });
        }
      }
      forEachChild(node, (child, index) => visit(child, [...at, index]));
    };
    moduleStatements(file.nf).forEach((statement, index) => {
      if (!skip(file.path, index)) visit(statement, [index]);
    });
  }
  // Links that all name one URL count only when no other candidate exists.
  const outranked = found.some((row) => row.oneUrl === undefined);
  const unreadable = outranked ? unread.filter((row) => row.oneUrl === undefined) : unread;
  const candidates = (outranked ? found.filter((row) => row.oneUrl === undefined) : found).map(
    ({ oneUrl: _oneUrl, ...row }) => row,
  );
  if (unreadable.length > 0) {
    const reason = unreadable[0]!.reason;
    return {
      kind: "ambiguous",
      reason,
      paths: [...new Set(unreadable.filter((row) => row.reason === reason).map((row) => row.path))],
    };
  }
  if (candidates.length > 1)
    return {
      kind: "ambiguous",
      reason: "several",
      paths: [
        ...new Set(
          candidates.map((row) => (row.kind === "links" ? row.container.path : row.array.path)),
        ),
      ],
    };
  return candidates[0] ?? { kind: "none" };
}

/** `node` as an operand fragment: its ids left out, which the executor recomputes. */
const fragment = (node: NormNode): NfFragmentNodeV1 =>
  withChildren(node, mapChildren(node, fragment), {});
const text = (kind: "StrLit" | "JsxText", value: string): NfFragmentNodeV1 => ({
  kind,
  atoms: [value],
  children: [],
});

/**
 * The operations that add `links` after the last link of `nav`, in order: for sibling links, a
 * `jsx.insert` of the last link without its `id`, with the new `href` and the label as its only content; for an
 * array, an `expression.element.insert` of the last item with the new `href` and label and its
 * other properties as they are. `files` are the files `nav` was read from.
 */
export function nfRouteNavLinkOperationsV1(
  files: readonly NormFile[],
  nav: Exclude<NfRouteNavV1, { kind: "none" | "ambiguous" }>,
  links: readonly { readonly label: string; readonly href: string }[],
): readonly NfOperationV1[] {
  const last = nav.items.at(-1)!;
  const template = fragment(
    nodeAtPath(files.find((file) => file.path === last.path)!.nf, last.occurrence!)!,
  );
  const made = links.map(({ label, href }): NfFragmentNodeV1 => {
    if (nav.kind === "links" && Element.is(template)) {
      // The last link's attributes with the new `href` and without its `id`, which must stay
      // unique in the document, its type arguments and ref, and the label as its only content.
      const attrs = Element.attrs(template)
        .filter((attr) => !(Attr.is(attr) && Attr.name(attr) === "id"))
        .map((attr) =>
          Attr.is(attr) && Attr.name(attr) === "href"
            ? withChildren(attr, [text("StrLit", href)])
            : attr,
        );
      const head = mapChildren(template, (child, index) =>
        index === Element.slots.attrList ? withChildren(child, attrs) : child,
      ).filter((_, index) => index < Element.contentChildSlot(template, 0));
      return withChildren(template, [...head, text("JsxText", label)]);
    }
    if (nav.kind === "array" && ObjectLit.is(template)) {
      return withChildren(
        template,
        ObjectLit.properties(template).map((prop) =>
          Prop.is(prop) && (Prop.key(prop) === "href" || Prop.key(prop) === nav.label)
            ? withChildren(prop, [text("StrLit", Prop.key(prop) === "href" ? href : label)])
            : prop,
        ),
      );
    }
    throw new TypeError(`navigation item is not a ${nav.kind === "links" ? "link" : "object"}`);
  });
  // Each goes right after the old last link, so the new ones go in reverse to keep their order.
  return made.reverse().map((item): NfOperationV1 => {
    const placement = { kind: "after" as const, sibling: last };
    const source = { kind: "nf" as const, nodes: [item] };
    return nav.kind === "links"
      ? { kind: "jsx.insert", parent: nav.container, placement, source }
      : { kind: "expression.element.insert", target: nav.array, placement, source };
  });
}
