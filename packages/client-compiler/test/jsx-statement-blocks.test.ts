/**
 * A braceless `if`, `else`, loop or label body that returns JSX keeps the element's setup inside
 * the branch (#1262). `@solidjs/babel-plugin` does this itself from rc.21 (#4450); a plugin that
 * regressed would run the setup on every path.
 */
import { describe, expect, it } from "vitest";

import { jsxBackendTransform } from "../src/compile/jsx-backend";

describe("braceless statement bodies that hold JSX", () => {
  it("keeps an `if` branch's element setup inside the branch", async () => {
    const source = `export const f = (r: any) => { if (r.k) return <b>{r.w.join()}</b>; return null; };`;
    const code = await jsxBackendTransform(source, "a.tsx");
    expect(code).toMatch(/if \(r\.k\) \{\s*var _el\$ = [^]*r\.w\.join\(\)[^]*return _el\$;\s*\}/u);
  });

  it("keeps an `else` branch's element setup inside the branch", async () => {
    const code = await jsxBackendTransform(
      `export const f = (r: any) => { if (r.k) return null; else return <b>{r.w}</b>; };`,
      "a.tsx",
    );
    expect(code).toMatch(/else \{\s*var _el\$ = /u);
  });

  it("keeps a loop body's element setup inside the loop, where its variable is bound", async () => {
    const code = await jsxBackendTransform(
      `export const f = (xs: any[]) => { for (const a of xs) return <b>{a.n}</b>; };`,
      "a.tsx",
    );
    expect(code).toMatch(/for \(const a of xs\) \{\s*var _el\$ = [^]*a\.n/u);
  });

  it("leaves a labelled loop on its label", async () => {
    const code = await jsxBackendTransform(
      `export const f = (xs: any[][]) => { outer: for (const a of xs) for (const b of a) if (b) continue outer; else return <b>{b}</b>; };`,
      "a.tsx",
    );
    expect(code).toMatch(/outer: for \(const a of xs\)/u);
    expect(code).toMatch(/else \{\s*var _el\$ = /u);
  });
});
