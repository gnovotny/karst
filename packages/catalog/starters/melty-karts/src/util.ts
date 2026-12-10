import { ReactiveECS } from "./lib/reactive-ecs/ReactiveECS";
import { RegisteredFreeEntity, RegisteredRng } from "./World";
import { EntityID } from "@oasys/oecs";

// Karst port (P8): a key typed into a text field (Helm's composer, a form field) is not game input.
// composedPath()[0] is the element inside an open shadow root; checkboxes and buttons stay game input.
const NON_TEXT_INPUT_TYPES = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"]); // Karst port (P8)
export function isTypingTarget(e: Event): boolean { // Karst port (P8)
  const target = e.composedPath()[0]; // Karst port (P8)
  if (!(target instanceof HTMLElement)) return false; // Karst port (P8)
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type); // Karst port (P8)
  return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target.isContentEditable; // Karst port (P8)
} // Karst port (P8)

let _rnd_result: [ number, number, ] = [ 0, 0.0, ];
export function rng(ecs: ReactiveECS): number {
  let seed = ecs.ecs.resources.get(RegisteredRng).seed;
  mulberry32v2(seed, _rnd_result);
  seed = _rnd_result[0];
  ecs.setResource(RegisteredRng, { seed, });
  return _rnd_result[1];
}

export function mulberry32v2(seed: number, out: [ seed: number, value: number, ]) {
  let t = seed += 0x6D2B79F5;
  t = Math.imul(t ^ t >>> 15, t | 1);
  t ^= t + Math.imul(t ^ t >>> 7, t | 61);
  let value = ((t ^ t >>> 14) >>> 0) / 4294967296;
  out[0] = seed;
  out[1] = value;
}


export function getFreeEntityOrCreate(ecs: ReactiveECS): EntityID {
  let query = ecs.ecs.query(RegisteredFreeEntity);
  for (let i = 0; i < query.archetypeCount; ++i) {
    let arch = query.archetypes[i];
    for (let j = 0; j < arch.entityCount; ++j) {
      let entityId = arch.entityIds[j] as EntityID;
      ecs.removeComponent(entityId, RegisteredFreeEntity);
      return entityId;
    }
  }
  return ecs.spawn();
}
