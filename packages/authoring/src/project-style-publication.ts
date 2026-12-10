/** Private projection from authenticated prepared style material to history publication. */
import {
  preparedColdStylePublicationObjectV1,
  type PreparedColdStylePublicationObjectKindV1,
  type PreparedColdStyleV1,
} from "@karst/style-engine/cold-style-provider";

import type { AcceptedStyleStatePublication } from "./accepted-project-history/history.js";

export interface ProjectStylePublicationWorkV1 {
  readonly styleObjectsPublishedFresh: number;
  readonly styleObjectBytesPublishedFresh: number;
  readonly styleObjectsPublishedReused: number;
  readonly styleObjectBytesPublishedReused: number;
}

const EMPTY_WORK: ProjectStylePublicationWorkV1 = Object.freeze({
  styleObjectsPublishedFresh: 0,
  styleObjectBytesPublishedFresh: 0,
  styleObjectsPublishedReused: 0,
  styleObjectBytesPublishedReused: 0,
});

const OBJECT_KINDS: readonly PreparedColdStylePublicationObjectKindV1[] = Object.freeze([
  "accepted-state",
  "epoch",
  "accumulator",
  "styled-project",
  "evidence",
  "compile-input",
  "artifact",
  "safety-certificate",
]);

const PROJECT_STYLE_PUBLICATION_AUTHORITIES = new WeakMap<
  object,
  PreparedColdStyleV1["material"]
>();
const PROJECT_STYLE_PUBLICATION_BYTES = new WeakMap<object, Uint8Array>();

function publicationObject(
  id: string,
  bytes: Uint8Array,
): { readonly id: string; readonly bytes: Uint8Array } {
  const object = {
    id,
    get bytes(): Uint8Array {
      return new Uint8Array(PROJECT_STYLE_PUBLICATION_BYTES.get(object)!);
    },
  };
  PROJECT_STYLE_PUBLICATION_BYTES.set(object, new Uint8Array(bytes));
  return Object.freeze(object);
}

/** Each published object's kind and encoded length, read without copying its bytes. */
export function projectStylePublicationObjectLengthsV1(
  publication: AcceptedStyleStatePublication,
): readonly { readonly kind: (typeof OBJECT_KINDS)[number]; readonly byteLength: number }[] {
  return publication.objects.map((object, index) =>
    Object.freeze({
      kind: OBJECT_KINDS[index]!,
      byteLength:
        PROJECT_STYLE_PUBLICATION_BYTES.get(object)?.byteLength ?? object.bytes.byteLength,
    }),
  );
}

/** Exact private material authority for a publication created by this helper. */
export function projectStylePublicationAuthorityV1(
  publication: AcceptedStyleStatePublication,
): PreparedColdStyleV1["material"] | undefined {
  return PROJECT_STYLE_PUBLICATION_AUTHORITIES.get(publication);
}

function addWork(
  left: ProjectStylePublicationWorkV1,
  right: ProjectStylePublicationWorkV1,
): ProjectStylePublicationWorkV1 {
  return Object.freeze({
    styleObjectsPublishedFresh: left.styleObjectsPublishedFresh + right.styleObjectsPublishedFresh,
    styleObjectBytesPublishedFresh:
      left.styleObjectBytesPublishedFresh + right.styleObjectBytesPublishedFresh,
    styleObjectsPublishedReused:
      left.styleObjectsPublishedReused + right.styleObjectsPublishedReused,
    styleObjectBytesPublishedReused:
      left.styleObjectBytesPublishedReused + right.styleObjectBytesPublishedReused,
  });
}

/**
 * Publishes only codec-owned bytes. The observer receives one completed-object delta,
 * so a later failure cannot erase publication work already performed.
 */
export function projectStylePublicationV1(
  style: PreparedColdStyleV1,
  observe?: (work: ProjectStylePublicationWorkV1) => void,
): Readonly<{
  publication: AcceptedStyleStatePublication;
  work: ProjectStylePublicationWorkV1;
}> {
  let work = EMPTY_WORK;
  const objects: { readonly id: string; readonly bytes: Uint8Array }[] = [];
  for (let index = 0; index < OBJECT_KINDS.length; index += 1) {
    const object = preparedColdStylePublicationObjectV1(style, index);
    if (object.kind !== OBJECT_KINDS[index]) {
      throw new TypeError(`prepared style publication has invalid ${OBJECT_KINDS[index]} position`);
    }
    const delta = Object.freeze(
      object.reused
        ? {
            styleObjectsPublishedFresh: 0,
            styleObjectBytesPublishedFresh: 0,
            styleObjectsPublishedReused: 1,
            styleObjectBytesPublishedReused: object.bytes.byteLength,
          }
        : {
            styleObjectsPublishedFresh: 1,
            styleObjectBytesPublishedFresh: object.bytes.byteLength,
            styleObjectsPublishedReused: 0,
            styleObjectBytesPublishedReused: 0,
          },
    );
    work = addWork(work, delta);
    observe?.(delta);
    objects.push(publicationObject(object.id, object.bytes));
  }

  if (objects[0]!.id !== style.material.acceptedStyleState.acceptedStyleStateId) {
    throw new TypeError("prepared style publication root does not match prepared material");
  }
  const publication = Object.freeze({
    acceptedStyleStateId: style.material.acceptedStyleState.acceptedStyleStateId,
    objects: Object.freeze(objects),
  });
  PROJECT_STYLE_PUBLICATION_AUTHORITIES.set(publication, style.material);
  return Object.freeze({
    publication,
    work,
  });
}
