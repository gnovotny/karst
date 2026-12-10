import { describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";

import type { EmittedModule } from "../src/compile/contracts";
import {
  emittedModuleMatchesHashV1,
  isVerifiedEmittedModuleV1,
  retainVerifiedEmittedModuleV1,
  verifiedEmittedModuleBytesV1,
} from "../src/compile/verified-module";

function moduleOf(text: string): EmittedModule {
  const bytes = new TextEncoder().encode(text);
  const hash = hashCanonicalId("b3:", bytes);
  return { bytes, hash, url: `/m/${hash}.js`, map: new Uint8Array() };
}

describe("verified emitted modules", () => {
  it("hashes an unregistered module on every check", () => {
    const module = moduleOf("export const a = 1;");
    expect(emittedModuleMatchesHashV1(module)).toBe(true);
    module.bytes[0] = 0x20;
    expect(emittedModuleMatchesHashV1(module)).toBe(false);
  });

  it("does not read a registered module's bytes again", () => {
    const module = moduleOf("export const b = 2;");
    const registered = Object.freeze({
      ...module,
      get bytes(): Uint8Array {
        throw new Error("bytes read");
      },
    });
    expect(isVerifiedEmittedModuleV1(registered)).toBe(false);
    expect(verifiedEmittedModuleBytesV1(registered)).toBeUndefined();
    retainVerifiedEmittedModuleV1(registered, module.bytes);
    expect(isVerifiedEmittedModuleV1(registered)).toBe(true);
    expect(emittedModuleMatchesHashV1(registered)).toBe(true);
    // Readers share the registered private copy instead of copying it.
    expect(verifiedEmittedModuleBytesV1(registered)).toBe(module.bytes);
  });

  it("refuses to register a module whose bytes a caller can change", () => {
    const module = moduleOf("export const c = 3;");
    expect(() => retainVerifiedEmittedModuleV1(Object.freeze({ ...module }), module.bytes)).toThrow(
      TypeError,
    );
    expect(() => retainVerifiedEmittedModuleV1(module, module.bytes)).toThrow(TypeError);
    module.bytes[0] = 0x20;
    expect(emittedModuleMatchesHashV1(module)).toBe(false);
  });
});
