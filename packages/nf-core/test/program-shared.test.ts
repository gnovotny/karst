import { describe, expect, it } from "vitest";

import { programClientDefaultEntryIdOf, type NfRecordView } from "../src/index";

// Program rows the client exchange, the server envelope and the issuers share. The program
// client envelope codec cases moved to the successor codec test (`nf-unit.test.ts`).

const MAIN = "karst-programs/demo/Main.tsx";

describe("Program client default entry", () => {
  const node = (name: string, flags: { readonly defaultExport?: true } = {}) => ({
    kind: "ComponentDecl",
    atoms: [name],
    children: [],
    id: `b3:${name}`,
    ...flags,
  });
  const entry = (modulePath: string, localName: string) => ({
    entryId: `client:${modulePath}#${localName}`,
    target: { modulePath, localName },
    callAbi: "linked-call/1",
  });
  const SIDE = "karst-programs/demo/Side.tsx";
  const program = (
    bodies: Readonly<Record<string, readonly object[]>>,
    entries: readonly object[],
  ) =>
    ({
      modules: Object.entries(bodies).map(([path, body]) => ({ path, body, exports: [] })),
      entries,
    }) as unknown as NfRecordView;

  it("is the entry whose declaration carries defaultExport, or null", () => {
    const entries = [entry(MAIN, "Panel"), entry(SIDE, "Side")];
    expect(
      programClientDefaultEntryIdOf(
        program(
          {
            [MAIN]: [node("Panel", { defaultExport: true })],
            [SIDE]: [node("Side")],
          },
          entries,
        ),
      ),
    ).toBe(`client:${MAIN}#Panel`);
    expect(
      programClientDefaultEntryIdOf(
        program({ [MAIN]: [node("Panel")], [SIDE]: [node("Side")] }, entries),
      ),
    ).toBeNull();
  });

  it("answers null for two defaults or a default that is not an entry, instead of choosing by order", () => {
    // The issuer never sends either (assembly refuses KST_PROGRAM_CLIENT_ENTRY_INVALID); a mount naming no entry then refuses KST_PROGRAM_CLIENT_ENTRY_INVALID.
    expect(
      programClientDefaultEntryIdOf(
        program(
          {
            [MAIN]: [node("Panel", { defaultExport: true })],
            [SIDE]: [node("Side", { defaultExport: true })],
          },
          [entry(MAIN, "Panel"), entry(SIDE, "Side")],
        ),
      ),
    ).toBeNull();
    expect(
      programClientDefaultEntryIdOf(
        program(
          {
            [MAIN]: [node("Panel", { defaultExport: true })],
          },
          [],
        ),
      ),
    ).toBeNull();
  });
});
