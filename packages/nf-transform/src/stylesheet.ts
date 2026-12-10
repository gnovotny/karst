/** Dependency-light normal form for the required project stylesheet. */

export type StylesheetId = `b3:${string}`;
export type StylesheetContentId = `b3:${string}`;

export interface StylesheetNF {
  readonly version: "stylesheet-nf-v1";
  readonly nodes: readonly StylesheetNodeNF[];
}

export type StylesheetNodeNF =
  | StylesheetImportNF
  | StylesheetAtRuleNF
  | StylesheetRuleNF
  | StylesheetDeclarationNF;

export interface StylesheetImportNF {
  readonly kind: "import";
  readonly specifier: string;
}

export interface StylesheetAtRuleNF {
  readonly kind: "at-rule";
  readonly name: string;
  readonly params: readonly string[];
  /** Undefined is a statement at-rule; an array, including empty, is a block. */
  readonly nodes?: readonly StylesheetNodeNF[];
}

export interface StylesheetRuleNF {
  readonly kind: "rule";
  readonly selector: string;
  readonly nodes: readonly StylesheetNodeNF[];
}

export interface StylesheetDeclarationNF {
  readonly kind: "declaration";
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
}

export interface ResolvedStyleImport {
  readonly specifier: string;
  readonly virtualPath: string;
  readonly contentId: StylesheetContentId;
  readonly authorityId: string;
}

export interface StylesheetSourceSpan {
  readonly start: number;
  readonly end: number;
}

export interface StylesheetProvenanceEntry {
  /** Child indexes from the stylesheet root to the semantic NF node. */
  readonly nodePath: readonly number[];
  readonly sourceSpan: StylesheetSourceSpan;
}

export interface StylesheetProvenance {
  readonly sourceLength: number;
  readonly entries: readonly StylesheetProvenanceEntry[];
}

export interface ProjectStylesheetSource {
  readonly path: "style.css";
  readonly source: string;
}

export interface NormStylesheetFile {
  readonly path: "style.css";
  readonly stylesheetId: StylesheetId;
  readonly nf: StylesheetNF;
  readonly imports: readonly ResolvedStyleImport[];
  readonly acceptedSource: string;
  readonly provenance: StylesheetProvenance;
}
