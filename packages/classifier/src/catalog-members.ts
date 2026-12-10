// The catalog session members the classifier controller reads, a request each. Kept apart from
// `controller.ts` so authoring's answer (`classifier-authoring-requests.ts`, in the authoring Worker) loads
// the list without the controller, which stays on serving with Helm.

export const CLASSIFIER_CATALOG_MEMBERS_V1 = Object.freeze([
  "list",
  "readBlueprint",
  "read",
  "expressionSlot",
  "ownedDeclarations",
  "elementFacts",
  "declarationFacts",
  "check",
  "collections",
  "collectionFieldPlaces",
  "pageFiles",
] as const);
export type ClassifierCatalogMemberV1 = (typeof CLASSIFIER_CATALOG_MEMBERS_V1)[number];
