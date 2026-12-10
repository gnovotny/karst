/**
 * The removed `requires(...)` vocabulary in element scope. `requires`, `serverOnly`,
 * `subject` and `given` are ordinary identifiers: unbound, each refuses KST_UNRESOLVED_IDENTIFIER like any
 * unresolved name; bound, each admits.
 */
import { describe, expect, it } from "vitest";

import { normalizeSource } from "../src/normalize-source";
import { normalizeProjectModules } from "../src/project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

type ThrownDiag = {
  readonly code?: string;
  readonly message?: string;
  readonly repair?: { readonly id?: string; readonly params?: Record<string, unknown> };
};

const MAIN = "app/main.tsx";
const NAMES = ["requires", "serverOnly", "subject", "given"] as const;

/** The two lanes that decide this, at different moments. Both must agree. */
const LANES = [
  [
    "single-module parse",
    (source: string) => normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ],
  [
    "project",
    (source: string) =>
      normalizeProjectModules([{ path: MAIN, source }], { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ],
] as const;

async function caught(run: () => Promise<unknown>): Promise<ThrownDiag | undefined> {
  try {
    await run();
    return undefined;
  } catch (e) {
    return e as ThrownDiag;
  }
}

describe("the removed requires vocabulary is ordinary in element scope", () => {
  for (const [lane, normalize] of LANES) {
    for (const name of NAMES) {
      it(`${lane}: an unbound \`${name}\` in a lifted handler refuses KST_UNRESOLVED_IDENTIFIER`, async () => {
        const diag = await caught(() =>
          normalize(`const root = <Text onTap={() => { ${name}(1); }}>go</Text>;\n`),
        );

        expect(diag?.code).toBe("KST_UNRESOLVED_IDENTIFIER");
        expect(diag?.message).toContain(`unresolved element attribute identifier ${name}`);
        expect(diag?.repair).toMatchObject({ id: "declare-element-reference", params: { name } });
      });

      it(`${lane}: a module binding named \`${name}\` admits`, async () => {
        const diag = await caught(() =>
          normalize(
            [
              `const ${name} = (n: number) => n;`,
              `const root = <Text onTap={() => { ${name}(1); }}>go</Text>;`,
              "",
            ].join("\n"),
          ),
        );

        expect(diag).toBeUndefined();
      });
    }
  }
});
