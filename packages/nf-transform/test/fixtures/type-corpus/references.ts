// Type references with entity names and arguments, `this`, and import types.
import type { Row } from "./rows";

export type Plain = Row;
export type Generic = Row<string>;
export type Nested = Map<string, Array<Row<number>>>;
export type Qualified = globalThis.Array<number>;
export type ImportPlain = import("./rows").Row<string>;
export type ImportQuery = typeof import("./rows");
export type ImportQueryMember = typeof import("./rows").value;
export type ImportWithAttributes = import("./rows", { with: { "resolution-mode": "import" } }).Row<string>;
export type ImportWithOtherAttribute = import("./rows", { with: { type: "json" } }).Row<string>;
export interface Chain {
  next(): this;
  same(other: this): boolean;
}
export interface ThisParameter {
  handle(this: Window, e: Event): void;
}
