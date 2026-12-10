/** Deterministic CSSOM and payload fakes shared by the program style tests. */
import type {
  StyleRuleEntry,
  StyleRuleIndex,
  StyleRuleKey,
} from "@karst/style-engine/style-rule-key";
import type { ProgramStylesV1 } from "../src/program-style-registry";

export const key = (name: string, order: number, variant = false): StyleRuleKey => [
  variant ? [{ kind: "range", order: 1, root: "min", value: "48rem", direction: "asc" }] : [],
  [order],
  -1,
  name,
];
export const entry = (name: string, order = 1): StyleRuleEntry => ({
  class: name,
  key: key(name, order),
  css: `.${name}{width:${order}px}`,
});
export const payload = (
  entries: readonly StyleRuleEntry[],
  epochId = "epoch-1",
  candidates?: readonly string[],
): ProgramStylesV1 => ({
  epochId,
  candidates: candidates ?? [...new Set(entries.map((row) => row.class))],
  classes: [...new Set(entries.map((row) => row.class))],
  entries,
  support: [
    {
      id: "property",
      css: "@property --program { syntax: '<number>'; inherits: false; initial-value: 0 }",
    },
  ],
});
class Layer {
  readonly name = "utilities";
  readonly cssRules: { cssText: string }[] = [];
  insertRule(css: string, index = this.cssRules.length): number {
    this.cssRules.splice(index, 0, { cssText: css });
    return index;
  }
  deleteRule(index: number): void {
    this.cssRules.splice(index, 1);
  }
}
export class Sheet {
  readonly layer = new Layer();
  readonly cssRules: { name?: string; cssText?: string; cssRules?: { cssText: string }[] }[] = [
    this.layer,
  ];
  constructor(rules: readonly string[] = []) {
    for (const css of rules) this.layer.insertRule(css);
  }
  insertRule(css: string, index = this.cssRules.length): number {
    this.cssRules.splice(index, 0, { cssText: css });
    return index;
  }
  deleteRule(index: number): void {
    this.cssRules.splice(index, 1);
  }
  /** The artifact text is irrelevant here: the index describes the sheet. */
  replaceSync(): void {}
  async replace(): Promise<this> {
    return this;
  }
  text(): string[] {
    return this.layer.cssRules.map((row) => row.cssText);
  }
}
export const index = (
  epochId = "epoch-1",
  entries: readonly StyleRuleEntry[] = [],
): StyleRuleIndex => ({
  epochId,
  utilityInsertionIndex: 0,
  rules: entries.map((row, cssRuleIndex) => ({ class: row.class, key: row.key, cssRuleIndex })),
});
