/**
 * The default "page not found" every Router Karst emits passes through: the execution context's
 * `_$notFound` on both hosts and the interpreter's `createRouter` host call. No Solid imports: the
 * application's own Router and Solid primitives arrive as arguments.
 */
/** The application's own Router and Solid primitives the not-found root reads; no Solid imports here. */
export interface NativeRouterNotFoundDepsV1 {
  /** `@solidjs/router`'s `useRouteMatches`. */
  readonly useRouteMatches: () => () => readonly unknown[];
  /** `@solidjs/router`'s `useLocation`. */
  readonly useLocation: () => { readonly pathname: string };
  /** `solid-js`'s `createMemo`. */
  readonly createMemo: <T>(compute: () => T, options: { readonly transparent: true }) => () => T;
}

/** A Router instance: a component with its own properties (`match`, `routes`, `config`, `paths`). */
type NativeRouterComponent = (props: Record<string, unknown>) => unknown;
type RootComponent = (props: Record<string, unknown>) => unknown;

/**
 * The part of the browser's DOM the default page uses, declared here so the module type-checks in
 * packages whose configuration has no DOM library (it is reached through `@karst/client-runtime`).
 */
interface PageElement {
  textContent: string | null;
  href?: string;
  readonly style: { cssText: string };
  setAttribute(name: string, value: string): void;
  append(...nodes: PageElement[]): void;
}
interface PageDocument {
  createElement(tag: string): PageElement;
}

/** `pathname` as the reader typed it (`/café`, not `/caf%C3%A9`); a malformed escape stays raw. */
function displayedPath(pathname: string): string {
  try {
    return decodeURI(pathname);
  } catch {
    return pathname;
  }
}

/**
 * The page's look: the app's theme tokens (`@karst/catalog` `theme.css`), each with a fallback for
 * an app without them, so it matches the app's theme and still reads plainly without one.
 */
const SECTION_STYLE =
  "display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0.75rem;min-height:60vh;margin:0 auto;max-width:40rem;padding:3rem 1.5rem;text-align:center;font-family:var(--font-sans,system-ui,sans-serif);line-height:1.5;color:var(--color-foreground,inherit)";
const STATUS_STYLE =
  "margin:0;font-size:0.75rem;font-weight:600;letter-spacing:0.08em;color:var(--color-muted-foreground,inherit)";
const HEADING_STYLE =
  "margin:0;font-size:1.5rem;font-weight:600;line-height:1.25;letter-spacing:-0.01em";
const TEXT_STYLE = "margin:0;font-size:0.9375rem;color:var(--color-muted-foreground,inherit)";
const PATH_STYLE =
  "padding:0.125rem 0.375rem;border-radius:calc(var(--radius,0.5rem) - 2px);background:var(--color-muted,rgba(127,127,127,0.15));color:var(--color-foreground,inherit);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:0.875em;overflow-wrap:anywhere";
const LINK_STYLE =
  "margin-top:0.5rem;display:inline-flex;align-items:center;height:2.25rem;padding:0 1rem;border-radius:var(--radius,0.5rem);background:var(--color-primary,CanvasText);color:var(--color-primary-foreground,Canvas);font-size:0.875rem;font-weight:500;text-decoration:none";

/** One element of the page: its tag, attributes, style and content (text, or a path chip). */
interface PagePart {
  readonly tag: string;
  readonly attributes?: Readonly<Record<string, string>>;
  readonly style: string;
  readonly content: readonly (string | PagePart)[];
}

/**
 * The page naming `pathname` (the reader's form, `displayedPath`): "404", "Page not found", a line
 * saying no page is there yet (an app being built may add it), and Go home, a link to `/`.
 */
function notFoundParts(pathname: string): PagePart {
  return {
    tag: "section",
    attributes: { "data-karst-not-found": "" },
    style: SECTION_STYLE,
    content: [
      { tag: "p", style: STATUS_STYLE, content: ["404"] },
      { tag: "h1", style: HEADING_STYLE, content: ["Page not found"] },
      {
        tag: "p",
        style: TEXT_STYLE,
        content: [
          "There's no page at ",
          { tag: "code", style: PATH_STYLE, content: [displayedPath(pathname)] },
          " yet.",
        ],
      },
      { tag: "a", attributes: { href: "/" }, style: LINK_STYLE, content: ["Go home"] },
    ],
  };
}

/** `part` as DOM. Text is `textContent`, so markup in the path renders as characters. */
function pageElement(document: PageDocument, part: PagePart): PageElement {
  const element = document.createElement(part.tag);
  for (const [name, value] of Object.entries(part.attributes ?? {}))
    element.setAttribute(name, value);
  element.style.cssText = part.style;
  const [only] = part.content;
  if (part.content.length === 1 && typeof only === "string") {
    element.textContent = only;
    return element;
  }
  for (const child of part.content) {
    if (typeof child !== "string") element.append(pageElement(document, child));
    else {
      const text = document.createElement("span");
      text.textContent = child;
      element.append(text);
    }
  }
  return element;
}

const escapeText = (text: string): string =>
  text.replace(
    /[&<>"]/gu,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!,
  );

/** `part` as markup; the path is escaped text. */
function pageHtml(part: PagePart): string {
  const attributes = Object.entries(part.attributes ?? {})
    .map(([name, value]) => ` ${name}="${escapeText(value)}"`)
    .join("");
  const [only] = part.content;
  const content =
    part.content.length === 1 && typeof only === "string"
      ? escapeText(only)
      : part.content
          .map((child) =>
            typeof child === "string" ? `<span>${escapeText(child)}</span>` : pageHtml(child),
          )
          .join("");
  return `<${part.tag}${attributes} style="${part.style}">${content}</${part.tag}>`;
}

/**
 * The default page in the browser: the path no route serves and a link to `/`. The path is text
 * (`textContent`), so markup in it renders as characters.
 */
function notFoundPage(document: PageDocument, pathname: string): PageElement {
  return pageElement(document, notFoundParts(pathname));
}

/**
 * The same page as server markup (the browser's `notFoundPage`), for a server render that writes
 * it (`nativeRouterNotFoundV1`'s `serverPage`). The path is escaped text.
 */
export function nativeRouterNotFoundHtmlV1(pathname: string): string {
  return pageHtml(notFoundParts(pathname));
}

/**
 * The Router Karst emits, with its default "page not found": the same component and own
 * properties, whose root (inside the authored root, when there is one) renders beside the outlet a
 * short page naming the path and linking to `/` while the Router matches nothing. It is not a
 * route, so route ids, the UI plan and the single-flight tree stay the authored table's, and an
 * authored catch-all matches first, so the page never shows under one. The browser builds the page
 * as DOM. A server render writes it only when it is given `serverPage` (the markup of
 * `nativeRouterNotFoundHtmlV1` as the server runtime's node): the island root Frame of a
 * server-owned entry, which the browser adopts without rendering it. A server render that hydrates
 * renders no unmatched path (`unmatched`). The memo is transparent, so it takes no hydration child
 * id and server and browser owners agree.
 */
export function nativeRouterNotFoundV1<R extends NativeRouterComponent>(
  router: R,
  deps: NativeRouterNotFoundDepsV1,
  serverPage?: (pathname: string) => unknown,
): R {
  const root =
    (authored: RootComponent | undefined): RootComponent =>
    (props) => {
      const matches = deps.useRouteMatches();
      const location = deps.useLocation();
      const fallback = deps.createMemo(
        () => {
          if (matches().length !== 0) return undefined;
          const document = (globalThis as { document?: PageDocument }).document;
          return document !== undefined
            ? notFoundPage(document, location.pathname)
            : serverPage?.(location.pathname);
        },
        { transparent: true },
      );
      if (authored === undefined) return [props.children, fallback];
      return authored(
        Object.defineProperties(
          {},
          {
            ...Object.getOwnPropertyDescriptors(props),
            children: {
              get: () => [props.children, fallback],
              enumerable: true,
              configurable: true,
            },
          },
        ),
      );
    };
  // Router reads `children` (its root) and `url` once, untracked; a non-function child keeps
  // Router's own handling of it.
  const wrapped = (props: Record<string, unknown>) =>
    router({
      get url() {
        return props.url;
      },
      get children() {
        const authored = props.children;
        return authored === undefined || typeof authored === "function"
          ? root(authored as RootComponent | undefined)
          : authored;
      },
    });
  const own = Object.getOwnPropertyDescriptors(router) as Record<string, PropertyDescriptor>;
  delete own.length;
  delete own.name;
  delete own.prototype;
  return Object.defineProperties(wrapped, own) as unknown as R;
}
