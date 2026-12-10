/** Test harness: source normalization through transform, then local evaluator execution. */
import { nodeOf, type NormNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

import { normalizeSource } from "../../../nf-transform/src/index";
import type { RunOptions, RunResult } from "../../src/evaluator/index";
import { Interpreter } from "../../src/evaluator/index";

export async function nf(source: string): Promise<NormNode> {
  return normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
}

/** Consumer-only tests build nodes before the source normalizer learns their syntax. */
export function rawNode(
  kind: NormNode["kind"],
  atoms: readonly string[] = [],
  children: readonly NormNode[] = [],
): NormNode {
  return nodeOf({ kind, atoms, children, id: "" });
}

export function runRoot(root: NormNode, opts: RunOptions = {}): RunResult {
  return new Interpreter().run(root, { budgetKind: "handler", ...opts });
}

export async function run(source: string, opts: RunOptions = {}): Promise<RunResult> {
  const root = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  return new Interpreter().run(root, { budgetKind: "handler", ...opts });
}

/** Value of the module's final expression statement. */
export async function val(source: string, opts: RunOptions = {}): Promise<unknown> {
  return (await run(source, opts)).value;
}

export async function fuelOf(source: string, opts: RunOptions = {}): Promise<number> {
  return (await run(source, opts)).fuelUsed;
}

/** Expect an InterpError with the given stable code. */
export async function expectCode(
  source: string,
  code: string,
  opts: RunOptions = {},
): Promise<unknown> {
  try {
    await run(source, opts);
  } catch (err) {
    const e = err as { code?: string };
    if (e.code !== code) {
      throw new Error(`expected ${code}, got ${String(e.code ?? err)}`);
    }
    return err;
  }
  throw new Error(`expected ${code}, but evaluation succeeded`);
}

/** Runs `body` inside an interpreted try/catch and returns the caught error's `name` (`"none"` if nothing threw). */
export async function caughtName(body: string, opts: RunOptions = {}): Promise<unknown> {
  return val(`let r = "none"; try { ${body} } catch (e) { r = e.name; } r;`, opts);
}

/**
 * Expect `body`, run inside an interpreted try/catch, to abort with an uncatchable
 * KST_INTERPRETED_FORM_UNSUPPORTED: the `catch` body (which calls the `mark` capability) never runs.
 */
export async function expectUncatchable(body: string, opts: RunOptions = {}): Promise<unknown> {
  let marked = 0;
  const mark = (): void => {
    marked += 1;
  };
  const err = await expectCode(
    `try { ${body} } catch (e) { mark(); }`,
    "KST_INTERPRETED_FORM_UNSUPPORTED",
    {
      ...opts,
      capabilities: { ...opts.capabilities, mark },
    },
  );
  if (marked !== 0) throw new Error("the catch body ran");
  return err;
}
