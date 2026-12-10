/**
 * A declared type that queries a value with `typeof` is checked by the installed type checker
 * against that value as it is now: a use that fit the old value fails once the value changes.
 */
import { afterAll, expect, test } from "vitest";
import { installedCheckerVerdicts } from "../../ts-checker/test/installed-checker-fixture";
import { componentResultVerdictInput } from "../src/component-result-verdict";
import { deriveProject } from "../src/project-derive";

const runner = installedCheckerVerdicts();
const strada = installedCheckerVerdicts("strada");
afterAll(() => Promise.all([runner.close(), strada.close()]));

const files = (field: string) => [
  {
    path: "src/data.ts",
    source: [
      `export const mails = [{ id: "1", ${field}: "a" }];`,
      "export function createState() { return { sort: mails[0]!.id }; }",
      "",
    ].join("\n"),
  },
  {
    path: "src/types.ts",
    source: [
      'import { createState, mails } from "./data";',
      "export type Mail = (typeof mails)[number];",
      "export type State = ReturnType<typeof createState>;",
      "export interface Inbox { first: (typeof mails)[0]; all: typeof mails }",
      "",
    ].join("\n"),
  },
  {
    path: "src/App.tsx",
    source: [
      'import type { Inbox, Mail, State } from "./types";',
      "export default function App(props: { mail: Mail; inbox: Inbox; state: State }) {",
      "  return <p>{props.mail.name}{props.inbox.first.id}{props.state.sort}</p>;",
      "}",
      "",
    ].join("\n"),
  },
];

test("the users of a typeof-derived type are checked against the queried value", async () => {
  const fits = await runner.verdict(
    componentResultVerdictInput(await deriveProject(files("name"))),
  );
  expect(fits.ok, JSON.stringify(fits.diagnostics)).toBe(true);

  // Only `src/data.ts` differs: `props.mail.name` in the unchanged App no longer exists.
  const stale = await runner.verdict(
    componentResultVerdictInput(await deriveProject(files("title"))),
  );
  expect(stale.ok).toBe(false);
  expect(stale.diagnostics).toEqual([
    expect.objectContaining({ code: "KST_TYPE_ERROR", fault: "user", file: "src/App.tsx" }),
  ]);
});

test("a type-only import of a value serves typeof and is refused as a value", async () => {
  const data = files("name")[0]!;
  const app = (imports: string, body: string) => [
    data,
    {
      path: "src/App.tsx",
      source: [
        imports,
        `export default function App(props: { mail: (typeof mails)[number] }) { ${body} }`,
        "",
      ].join("\n"),
    },
  ];
  for (const imports of [
    'import type { mails } from "./data";',
    'import { type mails } from "./data";',
  ]) {
    const verdict = await runner.verdict(
      componentResultVerdictInput(
        await deriveProject(app(imports, "return <p>{props.mail.name}</p>;")),
      ),
    );
    expect(verdict.ok, `${imports} ${JSON.stringify(verdict.diagnostics)}`).toBe(true);
  }

  // Outside `import type`, a read binding settles to a value binding whatever its `type` keyword;
  // the installed checker refuses the authored text (TS1361), on either checker.
  const readProject = await deriveProject([
    data,
    {
      path: "src/App.tsx",
      source: [
        'import { type createState as make } from "./data";',
        "export default function App() { const state = make(); return <p>{state.sort}</p>; }",
        "",
      ].join("\n"),
    },
  ]);
  for (const checker of [runner, strada]) {
    const read = await checker.verdict(componentResultVerdictInput(readProject));
    expect(read.ok).toBe(false);
    expect(read.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "KST_TYPE_ERROR",
        fault: "user",
        file: "src/App.tsx",
        tsCode: 1361,
      }),
    );
  }

  // Named as a type without `typeof`, the value is not a type (TS2749).
  const notAType = await runner.verdict(
    componentResultVerdictInput(
      await deriveProject([
        data,
        {
          path: "src/App.tsx",
          source: [
            'import type { mails } from "./data";',
            "export default function App(props: { mail: mails }) { return <p>{String(props.mail)}</p>; }",
            "",
          ].join("\n"),
        },
      ]),
    ),
  );
  expect(notAType.ok).toBe(false);
  expect(notAType.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "KST_TYPE_ERROR",
      fault: "user",
      file: "src/App.tsx",
      tsCode: 2749,
    }),
  );
});

// Every value use of a type-only import refuses; the gate depends on the use.
test.each([
  // A local spelled like the export is refused at normalization.
  [
    "a JSX child",
    'import type { mails } from "./data";',
    "return <p>{mails}</p>;",
    "KST_UNRESOLVED_IMPORT",
  ],
  [
    "an attribute value",
    'import type { mails } from "./data";',
    "return <p title={mails}>x</p>;",
    "KST_UNRESOLVED_IMPORT",
  ],
  [
    "a handler",
    'import type { createState } from "./data";',
    "return <button onClick={createState}>x</button>;",
    "KST_UNRESOLVED_IMPORT",
  ],
  [
    "a shorthand property",
    'import type { mails } from "./data";',
    "const o = { mails }; return <p>{o.mails.length}</p>;",
    "KST_UNRESOLVED_IMPORT",
  ],
  [
    "a call",
    'import type { createState } from "./data";',
    "const s = createState(); return <p>{s.sort}</p>;",
    "KST_UNRESOLVED_IMPORT",
  ],
  [
    "a value-level typeof",
    'import type { mails } from "./data";',
    "return <p>{typeof mails}</p>;",
    "KST_UNRESOLVED_IMPORT",
  ],
  // A read binding of a non-`import type` statement settles to a value: the checker refuses it.
  [
    "a renamed JSX child",
    'import { type mails as rows } from "./data";',
    "return <p>{rows}</p>;",
    1361,
  ],
  [
    "a renamed value-level typeof in JSX",
    'import { type mails as rows } from "./data";',
    "return <p>{typeof rows}</p>;",
    1361,
  ],
  // A tag is left to the installed checker.
  ["a JSX tag", 'import type { Card } from "./Card";', "return <Card />;", 1361],
  ["a renamed JSX tag", 'import type { Card as Tile } from "./Card";', "return <Tile />;", 1361],
])("a type-only import used as %s is refused", async (_name, imports, body, refusal) => {
  const project = [
    files("name")[0]!,
    { path: "src/Card.tsx", source: "export function Card() { return <i>c</i>; }\n" },
    { path: "src/App.tsx", source: `${imports}\nexport default function App() { ${body} }\n` },
  ];
  if (typeof refusal === "string") {
    await expect(deriveProject(project)).rejects.toMatchObject({ code: refusal });
    return;
  }
  const verdict = await runner.verdict(componentResultVerdictInput(await deriveProject(project)));
  expect(verdict.ok).toBe(false);
  expect(verdict.diagnostics).toEqual([
    expect.objectContaining({
      code: "KST_TYPE_ERROR",
      fault: "user",
      file: "src/App.tsx",
      tsCode: refusal,
    }),
  ]);
});
