import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { styleCompileNativeAuthority } from "./native-fixture.js";
import type { CssTransformProvider } from "../src/optimizer.js";

describe("CSS transform provider", () => {
  it("does not load a native addon while evaluating the dev command import closure", () => {
    const moduleUrl = new URL("../../cli/src/project/commands.ts", import.meta.url).href;
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        `import Module from "node:module";
       Module._extensions[".node"] = () => { throw new Error("native addon loaded during dev import"); };
       await import(${JSON.stringify(moduleUrl)});
       process.stdout.write("dev-import-ok\\n");`,
      ],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toBe("dev-import-ok\n");
  });

  it("uses the injected synchronous provider for both optimization passes", async () => {
    const { optimizeCss, OPTIMIZER_PRESET_ID } = await import("../src/optimizer.js");
    const native = styleCompileNativeAuthority();
    const calls: Array<{ code: Uint8Array; inputSourceMap?: string }> = [];
    const provider = {
      features: {
        Nesting: 1,
        MediaQueries: 2,
        LogicalProperties: 4,
        DirSelector: 8,
        LightDark: 16,
      },
      transform(input: Parameters<CssTransformProvider["transform"]>[0]) {
        calls.push({ code: input.code, inputSourceMap: input.inputSourceMap });
        return {
          code: Buffer.from("@media not (min-width: 1px) {}"),
          map: Buffer.from("{}"),
          exports: undefined,
          references: {},
          dependencies: undefined,
          warnings: [],
        };
      },
    } satisfies CssTransformProvider;
    const result = optimizeCss({
      css: "a { color: red }",
      compile: {
        toolchain: { lightningcssVersion: "1.32.0" },
        optimizerPreset: OPTIMIZER_PRESET_ID,
        selectedNative: { lightningcss: native.lightningcss, policyVersion: native.policyVersion },
      },
      expectedNative: native,
      cssTransformProvider: provider,
    });
    expect(result).toMatchObject({ ok: true, css: "@media not all and (min-width: 1px) {}" });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.inputSourceMap).toBeUndefined();
    expect(calls[1]?.inputSourceMap).toBe("{}");
  });
});
