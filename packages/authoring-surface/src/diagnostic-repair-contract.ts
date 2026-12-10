/** Registered repair alternatives shared by serving and authoring result owners. */
export function matchesRegisteredDiagnosticRepair(
  code: string,
  defaultRepairId: string,
  repair: { readonly id?: unknown; readonly params?: unknown },
): boolean {
  // diagnostics.md KST_DUPLICATE_TYPE_NAME: a type name collision names the binding to rename.
  if (code === "KST_DUPLICATE_TYPE_NAME" && repair.id === "rename-declaration") {
    const params = repair.params as Readonly<Record<string, unknown>> | undefined;
    return (
      params !== null &&
      typeof params === "object" &&
      !Array.isArray(params) &&
      typeof params.name === "string" &&
      params.name.length > 0
    );
  }
  // KST_REQUIRED_TEMPLATE_SLOT_UNFILLED: a held template fill names exactly the slot to supply.
  if (code === "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED" && repair.id === "supply-template-slot") {
    const params = repair.params as Readonly<Record<string, unknown>> | undefined;
    return (
      params !== null &&
      typeof params === "object" &&
      !Array.isArray(params) &&
      Object.keys(params).length === 1 &&
      typeof params.slot === "string" &&
      params.slot.length > 0
    );
  }
  // diagnostics.md KST_RESERVED_WORD_REFERENCE: a reserved reference names the word the expression reads.
  if (code === "KST_RESERVED_WORD_REFERENCE" && repair.id === "fix-parse-error") {
    const params = repair.params as Readonly<Record<string, unknown>> | undefined;
    return (
      params !== null &&
      typeof params === "object" &&
      !Array.isArray(params) &&
      typeof params.name === "string" &&
      params.name.length > 0
    );
  }
  if (
    code !== "KST_UNRESOLVED_IDENTIFIER" &&
    code !== "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE" &&
    code !== "KST_DUPLICATE_DECLARATION"
  )
    return repair.id === defaultRepairId;
  if (
    repair.params !== undefined &&
    (repair.params === null || typeof repair.params !== "object" || Array.isArray(repair.params))
  ) {
    return false;
  }
  const params = (repair.params ?? {}) as Readonly<Record<string, unknown>>;
  // diagnostics.md registers the params of KST_UNRESOLVED_IDENTIFIER, KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE and KST_DUPLICATE_DECLARATION. Candidate source
  // locations remain ordinary bounded JSON owned by the surrounding codec.
  if (repair.id === "declare-element-reference") {
    return (
      code === "KST_UNRESOLVED_IDENTIFIER" &&
      typeof params.name === "string" &&
      params.name.length > 0 &&
      !Object.hasOwn(params, "reason")
    );
  }
  if (repair.id === "rename-declaration") {
    return (
      code === "KST_DUPLICATE_DECLARATION" &&
      !Object.hasOwn(params, "reason") &&
      (params.name === undefined || (typeof params.name === "string" && params.name.length > 0)) &&
      (params.paths === undefined ||
        (Array.isArray(params.paths) &&
          params.paths.every((path) => typeof path === "string" && path.length > 0)))
    );
  }
  if (
    code !== "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE" ||
    repair.id !== "restructure-for-statement-lane" ||
    Object.hasOwn(params, "name")
  )
    return false;
  return params.reason === "entity-field-not-representable";
}
