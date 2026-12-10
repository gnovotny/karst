import type { AuthoredRef } from "./project-authoring-contracts";

/** Stable intern key for an authored ref. Independent of index projection. */
export function authoredRefKey(ref: AuthoredRef): string {
  switch (ref.kind) {
    case "project":
      return JSON.stringify([0]);
    case "file":
      return JSON.stringify([1, ref.path]);
    case "module-declaration":
      return JSON.stringify([2, ref.path, ref.declarationKind, ref.name]);
    case "component-declaration":
      return JSON.stringify([3, ref.path, ref.component, ref.declarationKind, ref.name]);
    case "site":
      return JSON.stringify([4, authoredRefKey(ref.owner), ref.siteKind, ref.siteId]);
  }
}
