/**
 * The successor declaration inventory reuses a frozen file's rows only while every module its
 * native-Solid resolution read still has the NF it read. Derivation gives an importer a new file
 * object when a module it imports changes, so these cases hand the inventory the importer's
 * retained file object directly.
 */
import { expect, test } from "vitest";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

import { deriveColdSemanticProject } from "../src/project-derive.js";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership.js";
import {
  declarationInventoryEvidenceV1,
  successorDeclarationInventoryV1,
} from "../src/project-revision-preparer.js";

const USE = `import { make } from "./sig";
const [count, setCount] = make(0);
export function App() { return <button onClick={() => setCount(count() + 1)}>{count()}</button>; }
`;
const ALIAS = `import { createSignal } from "solid-js";\nexport const make = createSignal;\n`;
const WRAPPER = `import { createSignal } from "solid-js";
export function make(value: number) { return createSignal(value); }
`;
const COUNT = "app/use.tsx\0count";

/** Frozen copies of one derivation's files, as fact carriers hold them, by path. */
async function files(sig: string) {
  const project = await deriveColdSemanticProject(
    [
      { path: "app/sig.ts", source: sig },
      { path: "app/use.tsx", source: USE },
    ],
    {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    },
  );
  return new Map(project.files.map((file) => [file.path, Object.freeze({ ...file })]));
}

test("a retained importer's native-Solid kind follows a change to the module it resolves through", async () => {
  const [alias, wrapper] = await Promise.all([files(ALIAS), files(WRAPPER)]);
  const use = alias.get("app/use.tsx")!;
  const before = { files: [alias.get("app/sig.ts")!, use] };
  const after = { files: [wrapper.get("app/sig.ts")!, use] };

  // `make` aliases createSignal, so the importer's tuple is a signal.
  const first = successorDeclarationInventoryV1(before);
  expect(first.get(COUNT)?.declarationKind).toBe("signal");
  // An unchanged project reuses the importer's retained row.
  expect(successorDeclarationInventoryV1(before).get(COUNT)).toBe(first.get(COUNT));

  // `make` becomes a wrapper; the importer's file object is the same, its classification is not.
  const next = successorDeclarationInventoryV1(after).get(COUNT);
  expect(next?.declarationKind).toBe("other");
  expect(next).toEqual(
    declarationInventoryEvidenceV1(after)
      .filter((row) => row.modulePath === "app/use.tsx" && row.localName === "count")
      .map(({ modulePath, localName, ...row }) => ({
        ...row,
        ref: { scope: "module", modulePath, localName },
      }))[0],
  );
});
