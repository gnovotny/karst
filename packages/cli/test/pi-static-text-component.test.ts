import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";

import { PiStaticTextComponent } from "../src/project/pi-static-text-component.js";

describe("PiStaticTextComponent", () => {
  it("keeps every diagnostic line within Pi's requested terminal width", () => {
    const diagnostic =
      "diagnostic: KST_ELEMENT_BINDING_INVALID: KST_ELEMENT_BINDING_INVALID: checkpoint element binding violates its component contract: catalog Tier-0 production derivation refused an occurrence; repair fix-element-binding";
    const component = new PiStaticTextComponent(diagnostic);

    const lines = component.render(164);

    expect(lines.every((line) => visibleWidth(line) <= 164)).toBe(true);
    expect(lines.join(" ")).toBe(diagnostic);
  });
});
