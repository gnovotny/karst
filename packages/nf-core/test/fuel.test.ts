import { expect, test } from "vitest";

import {
  ALLOC_BUDGET,
  ALLOC_COST,
  FUEL_BUDGET,
  FUEL_COST,
  FUEL_SURCHARGE,
  KINDS,
} from "../src/index";

// Fuel step table (docs/specs/nf-ir.md, Fuel step table).

test("every normal-form kind has a fuel cost (table completeness)", () => {
  for (const kind of KINDS) {
    expect(FUEL_COST[kind], `missing fuel cost for kind ${kind}`).toBeTypeOf("number");
  }
  expect(Object.keys(FUEL_COST).sort()).toEqual([...KINDS].sort());
});

test("fuel costs are deterministic non-negative integers", () => {
  for (const [kind, cost] of Object.entries(FUEL_COST)) {
    expect(Number.isInteger(cost), `${kind} cost must be an integer`).toBe(true);
    expect(cost, `${kind} cost must be >= 0`).toBeGreaterThanOrEqual(0);
  }
});

test("costs match the fuel step table", () => {
  expect(FUEL_COST.Ident).toBe(1);
  expect(FUEL_COST.NumLit).toBe(1);
  expect(FUEL_COST.Member).toBe(1);
  expect(FUEL_COST.Call).toBe(5);
  expect(FUEL_COST.Arrow).toBe(2);
  expect(FUEL_COST.FuncDecl).toBe(2);
  expect(FUEL_COST.ObjectLit).toBe(2);
  expect(FUEL_COST.ArrayLit).toBe(2);
  expect(FUEL_COST.TemplateLit).toBe(1);
  expect(FUEL_COST.ParamList).toBe(0);
  expect(FUEL_COST.Param).toBe(0);
  expect(FUEL_COST.TypeAnn).toBe(0);
  expect(FUEL_COST.AsExpr).toBe(0);
  expect(FUEL_COST.InlineServerCallableDecl).toBe(1);
  expect(FUEL_COST.CoreActionDecl).toBe(1);
  expect(FUEL_COST.RouterClientActionDecl).toBe(1);
  expect(FUEL_COST.RouterServerActionDecl).toBe(1);
  expect(FUEL_COST.RouterClientQueryDecl).toBe(1);
  expect(FUEL_COST.RouterServerQueryDecl).toBe(1);
  expect(FUEL_COST.SwitchStmt).toBe(1);
  expect(FUEL_COST.Case).toBe(1);
  expect(FUEL_COST.Default).toBe(1);
  expect(FUEL_COST.FunctionExpr).toBe(2);
  expect(FUEL_COST.OptionalChain).toBe(1);
  expect(FUEL_COST.ChainMember).toBe(1);
  expect(FUEL_COST.ChainIndex).toBe(1);
  expect(FUEL_COST.ChainCall).toBe(5);
  expect(FUEL_COST.ClassDecl).toBe(2);
  expect(FUEL_COST.ClassField).toBe(1);
  expect(FUEL_COST.ClassMethod).toBe(1);
  expect(FUEL_COST.ClassConstructor).toBe(1);
  expect(FUEL_COST.Super).toBe(1);
});

test("structural surcharges match the fuel step table", () => {
  expect(FUEL_SURCHARGE.perElement).toBe(1);
  expect(FUEL_SURCHARGE.perTemplateSpan).toBe(1);
  expect(FUEL_SURCHARGE.loopEdge).toBe(1);
  expect(FUEL_SURCHARGE.iterStep).toBe(1);
  expect(FUEL_SURCHARGE.capabilityCall).toBe(25);
  for (const storageOp of ["metadata", "grantUpload"] as const) {
    expect(
      FUEL_SURCHARGE.capabilityCall,
      `ctx.storage.${storageOp} must use the generic capability-call surcharge`,
    ).toBe(25);
  }
});

test("budgets re-export the fuel step table budgets exactly", () => {
  expect(FUEL_BUDGET.memo).toBe(50_000);
  expect(FUEL_BUDGET.effect).toBe(50_000);
  expect(FUEL_BUDGET.handler).toBe(250_000);
  expect(FUEL_BUDGET.sharedPureServer).toBe(250_000);
  // `pure` inherits the calling meter — deliberately absent.
  expect("pure" in FUEL_BUDGET).toBe(false);
});

// Allocation-metering axis.
// Host-local placeholders, calibration-owed — NOT frozen-spec rows.

test("allocation costs match the axis-raw table", () => {
  expect(ALLOC_COST.array).toBe(1);
  expect(ALLOC_COST.object).toBe(1);
  expect(ALLOC_COST.string).toBe(1);
  expect(ALLOC_COST.closure).toBe(1);
  expect(ALLOC_COST.observer).toBe(1); // sensor subscription label
});

test("allocation costs are deterministic non-negative integers", () => {
  for (const [unit, cost] of Object.entries(ALLOC_COST)) {
    expect(Number.isInteger(cost), `${unit} alloc cost must be an integer`).toBe(true);
    expect(cost, `${unit} alloc cost must be >= 0`).toBeGreaterThanOrEqual(0);
  }
});

test("allocation budgets match the placeholders", () => {
  expect(ALLOC_BUDGET.memo).toBe(100_000);
  expect(ALLOC_BUDGET.handler).toBe(500_000);
});
