// Real-service browser probes of runtime tracking: what the page's own observation
// (`installedPageObservation`) answers for rendered elements.
// `observedNodes` runs inside the page through `page.evaluate`, so it is self-contained.

/** One element's resolution as a browser test compares it. */
interface ObservedNode {
  /** `missing` when the selector matched nothing. */
  readonly kind: "exact" | "unavailable" | "missing";
  readonly reason?: string;
  /** The occurrence as `<kind> <container>/<siteId>`, e.g. `intrinsic InfoCard/s3`. */
  readonly at?: string;
  /** The occurrence's basis: a project `versionId`, or `program <programRevisionId>`. */
  readonly basis?: string;
  /** A server row's promotion cursor (`epoch:seq`); absent on a client registration. */
  readonly cursor?: string;
  /** The use path, innermost first, as `<container>/<siteId>`. */
  readonly uses?: readonly string[];
  readonly end?: string | null;
  /** The node resolves to a rendered instance (null at module scope). */
  readonly instance?: boolean;
}

export interface ObservedPage {
  readonly tracking: boolean | null;
  /** Distinct bases as `basis` names them, in the page's order. */
  readonly bases: readonly string[];
  /** Distinct server-row promotion cursors among the page's bases (`epoch:seq`). */
  readonly cursors: readonly string[];
  /** Mounted instances by component name, in document order. */
  readonly instances: readonly string[];
  /** Elements still carrying a server evidence attribute (the carrier is removed once applied). */
  readonly attributes: number;
  readonly nodes: Readonly<Record<string, ObservedNode>>;
}

/** The page's observation answers for `selectors`; with `all`, every match of each selector, in order. */
export function observedNodes(input: {
  readonly selectors: readonly string[];
  readonly all?: boolean;
}): ObservedPage {
  type Basis = {
    kind: string;
    versionId?: string;
    programRevisionId?: string;
    serverCursor?: { epoch: string; seq: number };
  };
  type Site = {
    container: {
      kind: string;
      modulePath?: string;
      declaration?: { localName?: string; modulePath: string };
    };
    siteId: string;
  };
  type Occurrence = { kind: string; basis: Basis; site: Site };
  type Resolution = {
    kind: string;
    reason?: string;
    occurrence?: Occurrence;
    instance?: unknown;
    uses?: { links: Occurrence[]; end: string | null };
  };
  type Runtime = {
    tracking: boolean;
    bases(): Basis[];
    resolve(node: Node): Resolution;
    instances(): { component: { declaration: { localName?: string } } }[];
  };
  const slot = globalThis as unknown as Record<symbol, Runtime | undefined>;
  const runtime =
    slot[Symbol.for("karst.runtime-observation.page")] ??
    slot[Symbol.for("karst.runtime-observation.page-off")];
  const basis = (value: Basis) =>
    value.kind === "project" ? value.versionId! : `program ${value.programRevisionId!}`;
  const cursor = (value: Basis) =>
    value.serverCursor === undefined
      ? undefined
      : `${value.serverCursor.epoch}:${String(value.serverCursor.seq)}`;
  const place = (site: Site) =>
    `${site.container.kind === "module" ? site.container.modulePath! : site.container.declaration!.localName!}/${site.siteId}`;
  const describe = (element: Element | null): ObservedNode => {
    if (element === null) return { kind: "missing" };
    if (runtime === undefined) return { kind: "unavailable", reason: "no observation installed" };
    const resolution = runtime.resolve(element);
    if (resolution.kind === "unavailable")
      return { kind: "unavailable", reason: resolution.reason! };
    const occurrence = resolution.occurrence!;
    return {
      kind: "exact",
      at: `${occurrence.kind} ${place(occurrence.site)}`,
      basis: basis(occurrence.basis),
      ...(cursor(occurrence.basis) === undefined ? {} : { cursor: cursor(occurrence.basis)! }),
      uses: resolution.uses!.links.map((link) => place(link.site)),
      end: resolution.uses!.end,
      instance: resolution.instance !== null,
    };
  };
  const nodes: Record<string, ObservedNode> = {};
  for (const selector of input.selectors) {
    if (input.all !== true) {
      nodes[selector] = describe(document.querySelector(selector));
      continue;
    }
    document.querySelectorAll(selector).forEach((element, index) => {
      nodes[`${selector} ${String(index)}`] = describe(element);
    });
  }
  return {
    tracking: runtime?.tracking ?? null,
    bases: runtime === undefined ? [] : [...new Set(runtime.bases().map(basis))],
    cursors:
      runtime === undefined
        ? []
        : [...new Set(runtime.bases().flatMap((value) => cursor(value) ?? []))],
    instances:
      runtime === undefined
        ? []
        : runtime.instances().map((row) => row.component.declaration.localName ?? "?"),
    attributes: document.querySelectorAll("[data-tro]").length,
    nodes,
  };
}
