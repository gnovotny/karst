import { workTimed } from "@karst/crypto/work";
import type { EntityStatement } from "@karst/nf-core";
import { projectShape, type ShapeProjection } from "@karst/db/shape";
import { isDeepFrozenData } from "./frozen-artifact.js";

/**
 * Projections of deeply frozen entity rosters. Such a roster cannot change, so every admission and
 * activation step of one artifact shares one projection instead of re-projecting it.
 */
const projections = new WeakMap<readonly EntityStatement[], ShapeProjection>();

/**
 * The projections of the last few rosters by content: successive images of one project usually
 * declare the same entities in fresh arrays. `projectShape` copies what it reads, so a projection
 * does not depend on which equal roster it was made from.
 */
const byContent = new Map<string, ShapeProjection>();
const BY_CONTENT_LIMIT = 4;

/**
 * Plain JSON text of `value` in its own key order, which a projection follows (field order is
 * column order). `undefined` for anything without exactly one such text: a non-plain object, an
 * own `undefined`, `-0`, a non-finite number, a sparse array, or a symbol or non-enumerable key.
 */
function contentText(value: unknown): string | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number")
    return Number.isFinite(value) && !Object.is(value, -0) ? JSON.stringify(value) : undefined;
  if (typeof value !== "object") return undefined;
  const parts: string[] = [];
  if (Array.isArray(value)) {
    if (
      Object.getPrototypeOf(value) !== Array.prototype ||
      Reflect.ownKeys(value).length !== value.length + 1
    )
      return undefined;
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) return undefined;
      const part = contentText(value[index]);
      if (part === undefined) return undefined;
      parts.push(part);
    }
    return `[${parts.join(",")}]`;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  // Every own key is an enumerable string key, so the text names everything a reader can read.
  if (Reflect.ownKeys(value).length !== Object.keys(value).length) return undefined;
  for (const key of Object.keys(value)) {
    const part = contentText((value as Record<string, unknown>)[key]);
    if (part === undefined) return undefined;
    parts.push(`${JSON.stringify(key)}:${part}`);
  }
  return `{${parts.join(",")}}`;
}

export function projectShapeOnce(entities: readonly EntityStatement[]): ShapeProjection {
  const known = projections.get(entities);
  if (known !== undefined) return known;
  if (!isDeepFrozenData(entities)) {
    return workTimed("server-host.project-shape", () => projectShape(entities));
  }
  const key = contentText(entities);
  let projection = key === undefined ? undefined : byContent.get(key);
  if (projection !== undefined) {
    // Most recently used last.
    byContent.delete(key!);
    byContent.set(key!, projection);
  } else {
    projection = workTimed("server-host.project-shape", () => projectShape(entities));
    if (key !== undefined) {
      if (byContent.size >= BY_CONTENT_LIMIT) byContent.delete(byContent.keys().next().value!);
      byContent.set(key, projection);
    }
  }
  projections.set(entities, projection);
  return projection;
}
