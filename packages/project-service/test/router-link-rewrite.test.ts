/**
 * A source write's `A` or `Link` imported from `@solidjs/router`, which the release's Router lacks,
 * becomes `<a>` when every use is a plain link tag; anything else is left for the gate to refuse.
 * The fixtures are the first page writes of live-brief runs 2026-11-27 (ee94d6 default.stargazing
 * and default.editorial, bab75f default.bakery), each refused TS2305 there.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { rewriteRouterLinksV1, routerLinkRewriteNoticesV1 } from "../src/router-link-rewrite.js";

const trial = (name: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`./fixtures/router-link/${name}.json`, import.meta.url), "utf8"),
    ) as { files: { path: string; source: string }[] }
  ).files;

/** The trial file as the rule should leave it: `<A>` tags renamed, `A` gone from the import. */
const linked = (source: string, name: string) =>
  source
    .replace(`import { ${name} } from "@solidjs/router";\n`, "")
    .replace(`import { ${name}, `, "import { ")
    .replaceAll(`<${name} `, "<a ")
    .replaceAll(`<${name}>`, "<a>")
    .replaceAll(`</${name}>`, "</a>");

describe("Router link rewrite on the trials' first writes", () => {
  it("rewrites every file that imports A, leaves the others, and counts the elements", () => {
    for (const name of ["stargazing", "editorial"]) {
      for (const file of trial(name)) {
        const rewritten = rewriteRouterLinksV1(file.path, file.source);
        if (!file.source.includes('@solidjs/router"')) {
          expect(rewritten, file.path).toBeUndefined();
          continue;
        }
        expect(rewritten?.source, file.path).toBe(linked(file.source, "A"));
        expect(rewritten?.source).not.toMatch(/<\/?A\b/u);
        expect(rewritten?.rewrites).toEqual([
          {
            path: file.path,
            component: "A",
            elements: file.source.match(/<A[\s>]/gu)?.length ?? 0,
          },
        ]);
      }
    }
  });

  it("keeps the other specifiers of the import as they were spelled", () => {
    const [stories] = trial("editorial").filter(
      (file) => file.path === "src/routes/stories/index.tsx",
    );
    expect(rewriteRouterLinksV1(stories!.path, stories!.source)?.source.split("\n", 1)[0]).toBe(
      'import { useLocation } from "@solidjs/router";',
    );
    const tight =
      'import {A,useParams} from "@solidjs/router";\nexport default () => <A href="/">Home</A>;\n';
    expect(rewriteRouterLinksV1("src/routes/x.tsx", tight)?.source).toBe(
      'import {useParams} from "@solidjs/router";\nexport default () => <a href="/">Home</a>;\n',
    );
    const last =
      'import { useParams, A } from "@solidjs/router";\nexport default () => <A href="/" />;\n';
    expect(rewriteRouterLinksV1("src/routes/x.tsx", last)?.source).toBe(
      'import { useParams } from "@solidjs/router";\nexport default () => <a href="/" />;\n',
    );
  });

  it("removes an import nothing uses, and rewrites Link and an aliased import", () => {
    // The bakery page imports Link and links with <a> only.
    const [bakery] = trial("bakery");
    const rewritten = rewriteRouterLinksV1(bakery!.path, bakery!.source);
    expect(rewritten?.source).toBe(linked(bakery!.source, "Link"));
    expect(rewritten?.rewrites).toEqual([{ path: bakery!.path, component: "Link", elements: 0 }]);
    expect(
      rewriteRouterLinksV1(
        "src/routes/x.tsx",
        'import { Link } from "@solidjs/router";\nexport default () => <nav><Link href="/" class="p-2">Home</Link><Link href="/a" /></nav>;\n',
      ),
    ).toEqual({
      source: 'export default () => <nav><a href="/" class="p-2">Home</a><a href="/a" /></nav>;\n',
      rewrites: [{ path: "src/routes/x.tsx", component: "Link", elements: 2 }],
    });
    expect(
      rewriteRouterLinksV1(
        "src/routes/x.tsx",
        'import { A as Go, useParams } from "@solidjs/router";\nexport default () => <Go href="/">Home</Go>;\n',
      ),
    ).toEqual({
      source:
        'import { useParams } from "@solidjs/router";\nexport default () => <a href="/">Home</a>;\n',
      rewrites: [{ path: "src/routes/x.tsx", component: "A", elements: 1 }],
    });
    // An href with one reading: a root-relative path, a fragment, a URL with a scheme, or a template
    // whose literal head is one.
    expect(
      rewriteRouterLinksV1(
        "src/routes/x.tsx",
        'import { A } from "@solidjs/router";\nexport default (p: { id: string }) => <nav><A href={"/"}>1</A><A href="#top">2</A><A href="https://example.com">3</A><A href="mailto:a@b.c">4</A><A href={`/items/${p.id}`}>5</A><A href={`/items`}>6</A></nav>;\n',
      )?.rewrites,
    ).toEqual([{ path: "src/routes/x.tsx", component: "A", elements: 6 }]);
    expect(
      rewriteRouterLinksV1(
        "src/routes/x.tsx",
        'import { A } from "@solidjs/router";\nexport default () => <p>Home</p>;\n',
      ),
    ).toEqual({
      source: "export default () => <p>Home</p>;\n",
      rewrites: [{ path: "src/routes/x.tsx", component: "A", elements: 0 }],
    });
  });

  it("leaves a use that is no plain link, another package's Link and text that does not parse", () => {
    const page = (imports: string, body: string) =>
      `${imports}\nexport default function Page(props: { to: string }) { return ${body}; }\n`;
    const router = 'import { A } from "@solidjs/router";';
    for (const [path, source] of [
      ["src/a.tsx", page(router, "<A {...props} href={props.to}>Go</A>")],
      ["src/a.tsx", page(router, '<A href="/" activeClass="on">Go</A>')],
      ["src/a.tsx", page(router, '<A href="/" end>Go</A>')],
      ["src/a.tsx", page(router, '<A href="/" replace>Go</A>')],
      ["src/a.tsx", page(router, '[A, <A href="/">Go</A>]')],
      ["src/a.tsx", page(router, '<A.Item href="/">Go</A.Item>')],
      [
        "src/a.tsx",
        page('import { NavLink } from "@solidjs/router";', '<NavLink href="/">Go</NavLink>'),
      ],
      ["src/a.tsx", page('import type { A } from "@solidjs/router";', "null")],
      [
        "src/a.tsx",
        page('import { Link } from "@solidjs/meta";', '<Link rel="icon" href="/x.svg" />'),
      ],
      ["src/a.tsx", page('import { Link } from "karst/catalog";', '<Link href="/">Go</Link>')],
      // A relative or computed href resolved against the route path under the old A; an <a>
      // resolves it against the document: two readings.
      ["src/a.tsx", page(router, '<A href="edit">Go</A>')],
      ["src/a.tsx", page(router, "<A href={props.to}>Go</A>")],
      ["src/a.tsx", page(router, "<A href={`${props.to}/edit`}>Go</A>")],
      ["src/a.tsx", page(router, '<A href="//cdn.example.com/x">Go</A>')],
      ["src/a.tsx", page(router, "<A>Go</A>")],
      // A `rel` marks a head link meant as @solidjs/meta's Link.
      [
        "src/a.tsx",
        page('import { Link } from "@solidjs/router";', '<Link rel="icon" href="/x.svg" />'),
      ],
      ["src/a.tsx", page(router, '<A href="/">Go</A')],
      ["src/a.ts", 'import { A } from "@solidjs/router";\nexport const link = A;\n'],
    ] as const)
      expect(rewriteRouterLinksV1(path, source), source).toBeUndefined();
  });
});

describe("Router link rewrite notices", () => {
  it("say what changed, saved or in the draft, and what to write next", () => {
    const one = [{ path: "src/routes/index.tsx", component: "A", elements: 6 }];
    expect(routerLinkRewriteNoticesV1(one, "saved")).toEqual([
      {
        code: "KST_ROUTER_LINK_REWRITTEN",
        fault: "user",
        message:
          "Saved with one rewrite: this Router has no A component, so the 6 <A> elements in src/routes/index.tsx are now <a> and A is gone from its @solidjs/router import. The Router handles same-origin links. The file now holds <a>: write <a href> in later edits and in patch context.",
        params: { component: "A", paths: ["src/routes/index.tsx"], elements: 6 },
      },
    ]);
    expect(routerLinkRewriteNoticesV1(one, "drafted")[0]!.message).toMatch(
      /^The working draft holds one rewrite: this Router has no A component, so the 6 <A> elements/u,
    );
    expect(routerLinkRewriteNoticesV1(one, "unchanged")[0]!.message).toMatch(
      /^Unchanged after one rewrite: this Router has no A component, so the 6 <A> elements/u,
    );
    const several = [
      { path: "src/routes/index.tsx", component: "A", elements: 6 },
      { path: "src/routes/news.tsx", component: "A", elements: 1 },
      { path: "src/routes/stories/index.tsx", component: "A", elements: 0 },
      { path: "src/routes/stories/[slug].tsx", component: "A", elements: 2 },
      { path: "src/routes/about.tsx", component: "Link", elements: 1 },
    ];
    expect(routerLinkRewriteNoticesV1(several, "saved").map((row) => row.message)).toEqual([
      "Saved with one rewrite: this Router has no A component, so the 9 <A> elements in src/routes/index.tsx, src/routes/news.tsx and src/routes/stories/[slug].tsx are now <a> and A is gone from their @solidjs/router imports. The Router handles same-origin links. The file now holds <a>: write <a href> in later edits and in patch context.",
      "Saved with one rewrite: this Router has no Link component, so the <Link> element in src/routes/about.tsx is now <a> and Link is gone from its @solidjs/router import. The Router handles same-origin links. The file now holds <a>: write <a href> in later edits and in patch context.",
    ]);
    expect(
      routerLinkRewriteNoticesV1([{ path: "src/x.tsx", component: "A", elements: 0 }], "saved")[0]!
        .message,
    ).toBe(
      "Saved with one rewrite: this Router has no A component, so A is gone from the @solidjs/router import in src/x.tsx. The Router handles same-origin links. The file now holds <a>: write <a href> in later edits and in patch context.",
    );
    expect(routerLinkRewriteNoticesV1(undefined, "saved")).toEqual([]);
  });
});
