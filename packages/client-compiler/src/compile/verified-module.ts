import { hashCanonicalId } from "@karst/crypto";

import type { EmittedModule } from "./contracts";

/**
 * Emitted modules whose bytes are private immutable copies that hash to their id, with that copy.
 * A module is registered by the owner that copied and verified it, so a later check needs no
 * hash. The compiler library and ecosystem bundle are over 1 MB each and are checked on every edit.
 */
const VERIFIED_EMITTED_MODULES = new WeakMap<EmittedModule, Uint8Array>();

/**
 * Register `module` with `bytes`, the private copy its `bytes` getter copies. Its owner asserts
 * `bytes` is never written and hashes to the module's id; a module is refused unless it is frozen
 * and reads its bytes through a getter.
 */
export function retainVerifiedEmittedModuleV1(module: EmittedModule, bytes: Uint8Array): void {
  if (
    !Object.isFrozen(module) ||
    Object.getOwnPropertyDescriptor(module, "bytes")?.get === undefined
  ) {
    throw new TypeError("a verified emitted module must be frozen and copy its bytes on read");
  }
  VERIFIED_EMITTED_MODULES.set(module, bytes);
}

/** Whether `module` is registered: its bytes are a private immutable copy that hashes to its id. */
export function isVerifiedEmittedModuleV1(module: EmittedModule): boolean {
  return VERIFIED_EMITTED_MODULES.has(module);
}

/**
 * A registered module's private bytes, shared instead of copied, or `undefined`. A reader keeps
 * them as long as it likes and never writes them: the delivery path only reads module bytes.
 */
export function verifiedEmittedModuleBytesV1(module: EmittedModule): Uint8Array | undefined {
  return VERIFIED_EMITTED_MODULES.get(module);
}

/** Whether `module`'s bytes hash to its id. A registered module is not read again. */
export function emittedModuleMatchesHashV1(module: EmittedModule): boolean {
  return (
    VERIFIED_EMITTED_MODULES.has(module) || hashCanonicalId("b3:", module.bytes) === module.hash
  );
}
