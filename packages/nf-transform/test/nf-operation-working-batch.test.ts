/**
 * The executor's working batch (`startNfOperationsV1`): a batch applied in segments, with forks
 * finished between them, finishes as one application of the concatenated list from the basis
 * (design `chained-call-preparation.md` §2.8.1). Every round-trip generator case is cut at random
 * points; each fork finished as trees or printed equals the run of the operations so far, and
 * leaves the batch it was forked from as it was. A printed finish given an earlier printed finish's
 * rows takes a created module's row only when it is equal, and equals the run from the basis. A
 * finish issues, validates and settles the import modes of only the trees no earlier finish of its
 * batch met, and still equals the run from the basis.
 */
import { describe, expect, test } from "vitest";

import {
  applyNfOperationsV1,
  applyNfOperationTreesV1,
  startNfOperationsV1,
  type NfChangedModuleV1,
  type NfOperationsInputV1,
  type NfOperationsOutcomeV1,
  type NfOperationTreesOutcomeV1,
  type NfOperationV1,
} from "../src/nf-operations";
import type { NormNode } from "@karst/nf-core";
import {
  issuedNormalizationOfV1,
  normalizeProjectModulesSync,
  type ProjectSource,
} from "../src/project";
import { FIXTURE_CATALOG_RECORDS } from "./support/catalog-records";
import { generatedRoundTripBatch, roundTripFixtures } from "./support/roundtrip-generator";

/** An outcome as its readers read it: every field of a printed run, a trees run's modules. */
function view(outcome: NfOperationsOutcomeV1 | NfOperationTreesOutcomeV1): string {
  if (outcome.kind === "refused") return JSON.stringify(outcome);
  const files = outcome.files.map((file) => [
    file.path,
    file.nf.id,
    file.imports,
    file.unresolvedProjectImports,
    file.sourceComments?.sourceFingerprint,
  ]);
  if (!("changed" in outcome)) return JSON.stringify(files);
  return JSON.stringify({
    files,
    verification: outcome.verification,
    changed: outcome.changed.map((row) => [
      row.path,
      row.created,
      row.text,
      row.file.nf.id,
      row.file.sourceComments,
      issuedNormalizationOfV1(row.file),
      row.hunks,
      row.reprinted,
      row.kept,
    ]),
    removed: outcome.removed,
    directPaths: outcome.directPaths,
    trustedPaths: outcome.trustedPaths,
    operations: outcome.operations,
    aliases: outcome.aliases,
  });
}

/** `run`'s value and the work it counted (`workCount`). */
function counted<T>(run: () => T): { readonly value: T; readonly counts: Map<string, number> } {
  const counts = new Map<string, number>();
  const host = globalThis as Record<string, unknown>;
  const previous = host.__karstWorkSinkV1;
  host.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: () => {},
    mark: () => {},
  };
  try {
    return { value: run(), counts };
  } finally {
    host.__karstWorkSinkV1 = previous;
  }
}

/** The settled trees a finish took from an earlier finish of its batch, by kind. */
const reusedOf = (counts: ReadonlyMap<string, number>) => ({
  issued: counts.get("nf.operations.settle.issued-reused") ?? 0,
  validated: counts.get("nf.operations.settle.validated-reused") ?? 0,
  modes: counts.get("nf.operations.settle.modes-reused") ?? 0,
});

/** The rows of `outcome` that are rows of `earlier`: the created modules it took. */
const takenFrom = (
  outcome: NfOperationsOutcomeV1,
  earlier: readonly NfChangedModuleV1[] | undefined,
): readonly string[] =>
  outcome.kind === "applied"
    ? outcome.changed.flatMap((row) =>
        earlier?.some((before) => before.file === row.file) === true ? [row.path] : [],
      )
    : [];

describe("NF working batch", () => {
  test("a batch applied in segments with forks equals one application", () => {
    let cases = 0,
      cut = 0,
      forks = 0,
      refused = 0,
      taken = 0,
      reused = 0;
    for (const fixture of roundTripFixtures()) {
      const seeds = fixture.name === "heavy" ? 4 : 100;
      for (let seed = 1; seed <= seeds; seed += 1) {
        const { operations, random } = generatedRoundTripBatch(fixture, seed);
        if (operations.length === 0) continue;
        cases += 1;
        const input = (list: readonly NfOperationV1[]): NfOperationsInputV1 => ({
          ...fixture.input,
          files: fixture.files,
          operations: list,
        });
        const whole = applyNfOperationsV1(input(operations));
        const working = startNfOperationsV1({ ...fixture.input, files: fixture.files });
        let at = 0;
        let stopped: ReturnType<typeof working.apply>;
        /** The last printed fork's rows, which every later printed finish is given. */
        let earlier: readonly NfChangedModuleV1[] | undefined;
        while (at < operations.length && stopped === undefined) {
          const end = at + 1 + random.int(operations.length - at);
          if (end < operations.length) cut += 1;
          stopped = working.apply(operations.slice(at, end));
          at = end;
          if (stopped !== undefined || !random.chance(0.6)) continue;
          // A fork finished here is the run of the operations so far, and leaves `working` as it was.
          forks += 1;
          const prefix = operations.slice(0, at);
          if (random.chance(0.5)) {
            const trees = counted(() => working.fork().finish("tree"));
            reused += reusedOf(trees.counts).issued;
            expect(view(trees.value), `${fixture.name} ${seed} trees`).toBe(
              view(applyNfOperationTreesV1(input(prefix))),
            );
          } else {
            const run = counted(() => working.fork().finish(undefined, undefined, earlier));
            const printed = run.value;
            reused += reusedOf(run.counts).issued;
            expect(view(printed), `${fixture.name} ${seed} printed`).toBe(
              view(applyNfOperationsV1(input(prefix))),
            );
            taken += takenFrom(printed, earlier).length;
            if (printed.kind === "applied") earlier = printed.changed;
          }
        }
        if (stopped !== undefined) refused += 1;
        expect(working.operations).toEqual(operations.slice(0, at));
        const finished = counted(() => stopped ?? working.finish(undefined, undefined, earlier));
        const last = finished.value;
        reused += reusedOf(finished.counts).issued;
        taken += takenFrom(last, earlier).length;
        expect(view(last), `${fixture.name} ${seed}`).toBe(view(whole));
      }
    }
    // Not vacuous: batches cut and forked, applied and refused.
    expect(cases).toBeGreaterThan(250);
    expect(cut).toBeGreaterThan(60);
    expect(forks).toBeGreaterThan(120);
    expect(refused).toBeGreaterThan(0);
    expect(refused).toBeLessThan(cases);
    expect(taken).toBeGreaterThan(0);
    // A later finish took trees an earlier one issued.
    expect(reused).toBeGreaterThan(0);
  }, 60_000);

  describe("a finish settles only the trees no earlier finish of its batch met", () => {
    const files = normalizeProjectModulesSync(
      [
        { path: "app/b.ts", source: "export const X = 1;\n" },
        { path: "app/d.ts", source: "export const d = 1;\n" },
      ],
      { catalogRecords: FIXTURE_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    ).files;
    const options = { catalogRecords: FIXTURE_CATALOG_RECORDS, files };
    const module = (path: string) => ({ kind: "module", path }) as const;
    const declare = (path: string, source: string): NfOperationV1 => ({
      kind: "declaration.create",
      owner: module(path),
      placement: { kind: "start" },
      source,
    });
    const importX = (path: string): NfOperationV1 => ({
      kind: "module.import.ensure",
      module: module(path),
      binding: {
        kind: "project",
        declaration: { kind: "declaration", scope: "module", path: "app/b.ts", name: "X" },
      },
    });
    /**
     * `app/a.ts` reading `X` of `app/b.ts` as a type only, so settling rewrites its value import;
     * `app/c.ts` reading it as a value, and `app/e.tsx`, which settling leaves as they are.
     */
    const TIP: readonly NfOperationV1[] = [
      { kind: "module.create", path: "app/a.ts" },
      importX("app/a.ts"),
      declare("app/a.ts", "export type Z = typeof X;"),
      { kind: "module.create", path: "app/c.ts" },
      importX("app/c.ts"),
      declare("app/c.ts", "export const y = X;"),
      { kind: "module.create", path: "app/e.tsx" },
      declare("app/e.tsx", "export function E() {\n  return <main />;\n}"),
    ];
    const textOf = (outcome: NfOperationsOutcomeV1, path: string) =>
      outcome.kind === "applied"
        ? outcome.changed.find((row) => row.path === path)?.text
        : undefined;
    /**
     * The tip's view (a fork finished as trees, then printed), then `later` applied after the tip
     * and finished printed: equal to the run from the basis. Returns both prints of `app/a.ts` and
     * the trees the last finish took from the view's.
     */
    const continued = (later: readonly NfOperationV1[]) => {
      const working = startNfOperationsV1(options);
      expect(working.apply(TIP)).toBeUndefined();
      expect(view(working.fork().finish("tree"))).toBe(
        view(applyNfOperationTreesV1({ ...options, operations: TIP })),
      );
      const tip = working.fork().finish();
      expect(view(tip)).toBe(view(applyNfOperationsV1({ ...options, operations: TIP })));
      expect(working.apply(later)).toBeUndefined();
      const final = counted(() => working.finish());
      expect(view(final.value)).toBe(
        view(applyNfOperationsV1({ ...options, operations: [...TIP, ...later] })),
      );
      return {
        before: textOf(tip, "app/a.ts"),
        after: textOf(final.value, "app/a.ts"),
        reused: reusedOf(final.counts),
      };
    };

    test("a module no later operation writes takes the view's issued, validated and settled tree", () => {
      const { before, after, reused } = continued([declare("app/d.ts", "export const e = 2;")]);
      expect(after).toBe(before);
      // `app/c.ts` and `app/e.tsx`. `app/d.ts` is a tree no finish met, and each settle of
      // `app/a.ts` rewrites its import into a tree of its own.
      expect(reused).toEqual({ issued: 2, validated: 2, modes: 2 });
    });

    test("a module a later operation writes settles again: its import mode follows the new read", () => {
      const { before, after, reused } = continued([declare("app/a.ts", "export const w = X;")]);
      expect(before).toContain('import { type X } from "./b";');
      expect(after).toContain('import { X } from "./b";');
      // `app/c.ts` and `app/e.tsx`.
      expect(reused).toEqual({ issued: 2, validated: 2, modes: 2 });
    });
  });

  describe("a created module takes an earlier printed row only when it is equal", () => {
    const BASIS: ProjectSource = [
      { path: "app/b.ts", source: "export const X = 1;\n" },
      { path: "app/c.ts", source: "export const X = 2;\n" },
      { path: "app/d.ts", source: "export const d = 1;\n" },
      {
        path: "app/main.tsx",
        source:
          "export function App() {\n  return (\n    <div>\n      <section>\n        <b>\n" +
          "          {/* bold-note */}\n          x\n        </b>\n      </section>\n      <aside />\n" +
          "    </div>\n  );\n}\n",
      },
    ];
    const normalize = (sources: ProjectSource) =>
      normalizeProjectModulesSync(sources, {
        catalogRecords: FIXTURE_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      }).files;
    const files = normalize(BASIS);
    /** A node handle on the element `tag` of `nf`, placed at `path`. */
    const element = (nf: NormNode, path: string, tag: string) => {
      let found: NormNode | undefined;
      const visit = (node: NormNode): void => {
        if (node.kind === "Element" && node.atoms[0] === tag) found = node;
        node.children.forEach(visit);
      };
      visit(nf);
      return { kind: "node", path, id: found!.id } as const;
    };
    const main = files.find((file) => file.path === "app/main.tsx")!.nf;
    const options = { catalogRecords: FIXTURE_CATALOG_RECORDS, files };
    const module = (path: string) => ({ kind: "module", path }) as const;
    const E = { kind: "component", path: "app/e.tsx", name: "E" } as const;
    /** The tip: `app/a.ts` created, reading `X` from `app/b.ts`, and `app/e.tsx` rendering `<main><i /></main>`. */
    const TIP: readonly NfOperationV1[] = [
      { kind: "module.create", path: "app/a.ts" },
      {
        kind: "module.import.ensure",
        module: module("app/a.ts"),
        binding: {
          kind: "project",
          declaration: { kind: "declaration", scope: "module", path: "app/b.ts", name: "X" },
        },
      },
      {
        kind: "declaration.create",
        owner: module("app/a.ts"),
        placement: { kind: "start" },
        source: "export const y = X;",
      },
      { kind: "module.create", path: "app/e.tsx" },
      {
        kind: "declaration.create",
        owner: module("app/e.tsx"),
        placement: { kind: "start" },
        source: "export function E() {\n  return <main />;\n}",
      },
      { kind: "jsx.insert", parent: E, placement: { kind: "first" }, source: "<i />", as: "i" },
    ];
    /**
     * The tip's printed rows (as `rows` gives them), then `later` applied after it and finished
     * with them: equal to the run from the basis, and the modules that took a row.
     */
    const continued = (
      later: readonly NfOperationV1[],
      rows = (changed: readonly NfChangedModuleV1[]) => changed,
    ) => {
      const working = startNfOperationsV1(options);
      expect(working.apply(TIP)).toBeUndefined();
      const tip = working.fork().finish();
      if (tip.kind !== "applied") throw new Error(JSON.stringify(tip));
      const earlier = rows(tip.changed);
      expect(working.apply(later)).toBeUndefined();
      const outcome = working.finish(undefined, undefined, earlier);
      expect(view(outcome)).toBe(
        view(applyNfOperationsV1({ ...options, operations: [...TIP, ...later] })),
      );
      return takenFrom(outcome, earlier);
    };
    const untouched: readonly NfOperationV1[] = [
      {
        kind: "declaration.create",
        owner: module("app/d.ts"),
        placement: { kind: "start" },
        source: "export const e = 2;",
      },
    ];

    test("an untouched created module takes it", () => {
      expect(continued(untouched)).toEqual(["app/a.ts", "app/e.tsx"]);
    });

    test("a created module a later operation writes prints again", () => {
      expect(
        continued([
          {
            kind: "declaration.create",
            owner: module("app/a.ts"),
            placement: { kind: "start" },
            source: "export const z = 2;",
          },
        ]),
      ).toEqual(["app/e.tsx"]);
    });

    test("a created module whose manifest differs from the row's prints again", () => {
      // Routing can change a manifest row without changing NF (a re-export of `X` moved to
      // `app/c.ts`); no operation edits a re-export, so the row is given as that manifest.
      const routed = (changed: readonly NfChangedModuleV1[]) =>
        changed.map((row) =>
          row.path === "app/a.ts"
            ? {
                ...row,
                file: { ...row.file, imports: [{ local: "X", imported: "X", specifier: "./c" }] },
              }
            : row,
        );
      expect(continued(untouched, routed)).toEqual(["app/e.tsx"]);
    });

    test("a created module a commented element passed through prints again", () => {
      // `<b>` brings its comment into `app/e.tsx`, and the `<i>` holding it gives way to a new
      // `<i />`: the NF is the tip's, but the module now has a comment basis.
      expect(
        continued([
          {
            kind: "jsx.move",
            target: element(main, "app/main.tsx", "b"),
            parent: { kind: "alias", name: "i" },
            placement: { kind: "first" },
          },
          { kind: "jsx.remove", target: { kind: "alias", name: "i" }, comments: "remove" },
          { kind: "jsx.insert", parent: E, placement: { kind: "first" }, source: "<i />" },
        ]),
      ).toEqual(["app/a.ts"]);
    });
  });

  test("a refusal or a finish spends the batch", () => {
    const fixture = roundTripFixtures()[0]!;
    const working = startNfOperationsV1({ ...fixture.input, files: fixture.files });
    const refused = working.apply([{ kind: "module.remove", path: "src/absent.tsx" }]);
    expect(refused).toMatchObject({ kind: "refused", index: 0 });
    expect(() => working.fork()).toThrow(/spent/u);
    const finished = startNfOperationsV1({ ...fixture.input, files: fixture.files });
    expect(finished.finish()).toMatchObject({ kind: "applied", verification: "none" });
    expect(() => finished.apply([])).toThrow(/spent/u);
  });
});
