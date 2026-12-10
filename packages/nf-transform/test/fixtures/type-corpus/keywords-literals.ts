// Keyword, literal and template literal types (ts.KeywordTypeSyntaxKind, LiteralType, TemplateLiteralType).
export type Keywords = [any, unknown, never, void, undefined, null, string, number, bigint, boolean, symbol, object];
export type Literals = "a" | 'b' | 1 | -1 | 0x10 | 1.5e3 | 1n | -1n | true | false | `plain`;
export type Template<N extends string> = `a${N}b${number}c${"x" | "y"}`;
export type TemplateHeadOnly = `${string}`;
