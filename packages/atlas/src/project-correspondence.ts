import { lengthPrefixedUtf8 } from "@karst/crypto";

export type AuthoredDeclarationRef =
  | {
      readonly scope: "module";
      readonly modulePath: string;
      readonly localName: string;
    }
  | {
      readonly scope: "component";
      readonly modulePath: string;
      readonly componentName: string;
      readonly localName: string;
    };

export interface DeclarationCorrespondence {
  readonly previous: AuthoredDeclarationRef;
  readonly next: AuthoredDeclarationRef;
  readonly identity: "equal" | "break";
  readonly evidence:
    | "stable-identity"
    | "recorded-provenance"
    | "exact-content"
    | "name-contract"
    | "structural"
    /** An explicit break hint. Its identity is always `break`, and it is never continuous. */
    | "explicit-break";
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

export function encodeAuthoredDeclarationRef(reference: AuthoredDeclarationRef): Uint8Array {
  return reference.scope === "module"
    ? concatBytes([
        Uint8Array.of(0),
        lengthPrefixedUtf8(reference.modulePath),
        lengthPrefixedUtf8(reference.localName),
      ])
    : concatBytes([
        Uint8Array.of(1),
        lengthPrefixedUtf8(reference.modulePath),
        lengthPrefixedUtf8(reference.componentName),
        lengthPrefixedUtf8(reference.localName),
      ]);
}

function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const sharedLength = Math.min(left.length, right.length);
  for (let index = 0; index < sharedLength; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.length - right.length;
}

/** Encodings of frozen refs whose fields are strings; such a ref cannot change. Never handed out. */
const FROZEN_REF_BYTES = new WeakMap<AuthoredDeclarationRef, Uint8Array>();

function comparisonBytes(reference: AuthoredDeclarationRef): Uint8Array {
  const known = FROZEN_REF_BYTES.get(reference);
  if (known !== undefined) return known;
  const bytes = encodeAuthoredDeclarationRef(reference);
  if (
    Object.isFrozen(reference) &&
    Object.getPrototypeOf(reference) === Object.prototype &&
    Object.values(Object.getOwnPropertyDescriptors(reference)).every(
      (field) => "value" in field && typeof field.value === "string",
    )
  )
    FROZEN_REF_BYTES.set(reference, bytes);
  return bytes;
}

export function compareAuthoredDeclarationRefs(
  left: AuthoredDeclarationRef,
  right: AuthoredDeclarationRef,
): number {
  return compareBytes(comparisonBytes(left), comparisonBytes(right));
}

/**
 * Continuity of one declaration pair: the same declaration in the same scope under the
 * same name, paired by `exact-content` or `name-contract` evidence, with or without edited content.
 * A rename, a move, a structural or re-anchored pair and an `explicit-break` hint are not
 * continuous. This is the single predicate behind site matching inside an edited declaration
 * and runtime signal transfer.
 */
export function continuousDeclarationCorrespondence(row: DeclarationCorrespondence): boolean {
  return (
    (row.evidence === "exact-content" || row.evidence === "name-contract") &&
    compareAuthoredDeclarationRefs(row.previous, row.next) === 0
  );
}

/**
 * Whether a declaration pair carries its sites: `equal`, or continuous by
 * {@link continuousDeclarationCorrespondence}. A component usage matches by head exactly when its
 * binding's pair satisfies this; an `explicit-break` pair never does.
 */
export function siteContinuousDeclarationCorrespondence(row: DeclarationCorrespondence): boolean {
  return row.identity === "equal" || continuousDeclarationCorrespondence(row);
}
