/**
 * Authored-site roster identity over derived project facts: the roster id binds the accepted
 * head while row refs do not, and a source-row insertion moves refs and NF paths but keeps
 * content ids. The process roster memo reuses a roster only for the same frozen carrier at the
 * same head.
 */
import { expect, test } from "vitest";

import {
  deriveAuthenticatedAuthoredSiteRoster,
  factAuthoredSiteRosterV1,
} from "../src/authored-site-occurrences.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";
import { context } from "./project-preparation-fixture.js";

const E = new TextEncoder();

async function facts(children: string, prefix = "", header = "") {
  return (
    await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: {
          revision: 1,
          files: [
            {
              path: "app/main.tsx",
              kind: "module",
              bytes: E.encode(
                `${header}export function App(){ ${prefix} return <main>${children}</main>; }`,
              ),
            },
          ],
        },
        assets: { revision: 1, assets: [] },
        derivationContext: context(),
        changedSourcePaths: ["app/main.tsx"],
      },
      new AbortController().signal,
    )
  ).facts;
}

function head(value: Awaited<ReturnType<typeof facts>>, seq = 0) {
  return {
    sessionId: "authored-site-roster-identity",
    walEpoch: "epoch",
    seq,
    projectId: value.normalized.revision.normalizedProjectRevisionId,
  };
}

function roster(value: Awaited<ReturnType<typeof facts>>, seq = 0) {
  return deriveAuthenticatedAuthoredSiteRoster(value.derived, head(value, seq));
}

function buttons(value: Awaited<ReturnType<typeof facts>>) {
  return roster(value).rows.filter(
    (row) => row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === "button",
  );
}

test("a roster's id binds the accepted head while its row refs do not", async () => {
  const value = await facts("<button>Save</button><button>Save</button>");
  const first = roster(value);
  const laterHead = roster(value, 1);
  expect(first.rosterId).not.toBe(laterHead.rosterId);
  expect(first.rows.map((row) => row.ref)).toEqual(laterHead.rows.map((row) => row.ref));
  // Equal buttons share a content id at distinct occurrence paths.
  const [left, right] = buttons(value);
  expect(left!.contentId).toBe(right!.contentId);
  expect(left!.occurrencePath).not.toEqual(right!.occurrencePath);
});

test("source-row insertion shifts roster refs as well as NF paths", async () => {
  const before = await facts("<button>Save</button><button>Save</button>");
  const after = await facts("<button>Save</button><button>Save</button>", "const extra = 1;");
  const previous = buttons(before);
  const next = buttons(after);
  expect(next.map((row) => row.contentId)).toEqual(previous.map((row) => row.contentId));
  expect(next.map((row) => row.ref)).not.toEqual(previous.map((row) => row.ref));
  expect(next.map((row) => row.occurrencePath)).not.toEqual(
    previous.map((row) => row.occurrencePath),
  );
});

test("the fact roster memo keys on the carrier object and every head field", async () => {
  const value = await facts("<button>Save</button>");
  const other = await facts("<section>Other</section>");
  const carrier = Object.freeze({ files: value.derived.files });
  const first = factAuthoredSiteRosterV1(carrier, head(value));
  expect(factAuthoredSiteRosterV1(carrier, head(value))).toBe(first);
  // The same carrier at a head differing in any one field derives a roster bound to that head.
  const base = head(value);
  for (const next of [
    { ...base, sessionId: "other-session" },
    { ...base, walEpoch: "other-epoch" },
    { ...base, seq: 1 },
    { ...base, projectId: head(other).projectId },
  ]) {
    const moved = factAuthoredSiteRosterV1(carrier, next);
    expect(moved).not.toBe(first);
    expect(moved.head).toEqual(next);
    expect(moved.rosterId).toBe(deriveAuthenticatedAuthoredSiteRoster(carrier, next).rosterId);
  }
  // Two carriers at one head each get the roster of their own files.
  const otherCarrier = Object.freeze({ files: other.derived.files });
  const shared = head(value, 7);
  const own = factAuthoredSiteRosterV1(carrier, shared);
  const theirs = factAuthoredSiteRosterV1(otherCarrier, shared);
  expect(theirs).not.toBe(own);
  expect(theirs.rows).toEqual(deriveAuthenticatedAuthoredSiteRoster(otherCarrier, shared).rows);
  expect(theirs.rows).not.toEqual(own.rows);
  expect(factAuthoredSiteRosterV1(carrier, shared)).toBe(own);
});

test("a control imported from @solidjs/web, which re-exports solid-js's, heads control-flow", async () => {
  for (const specifier of ["solid-js", "@solidjs/web"]) {
    const value = await facts(
      "<Show when={true}>a</Show><For each={[1]}>{(n) => n}</For><Switch><Match when={true}>m</Match></Switch>",
      "",
      `import { For, Match, Show, Switch } from "${specifier}";\n`,
    );
    const heads = roster(value).rows.flatMap((row) =>
      row.kind === "element" && row.head.kind !== "intrinsic" ? [row.head] : [],
    );
    expect(heads, specifier).toEqual([
      { kind: "control-flow", binding: "Show" },
      { kind: "control-flow", binding: "For" },
      { kind: "control-flow", binding: "Switch" },
      { kind: "control-flow", binding: "Match" },
    ]);
  }
});
