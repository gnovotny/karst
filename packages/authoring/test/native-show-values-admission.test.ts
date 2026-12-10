import { readFileSync } from "node:fs";
import { decode, encode } from "@karst/nf-core";
import { printProject } from "@karst/nf-transform";
import { expect, test } from "vitest";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";

test("the exact batch23 Show false candidate survives canonical and native admission", async () => {
  // App is call3 plus the KST_ACTION_PENDING_SIGNAL_UNSUPPORTED repair of its pending flag; schema/operations are call8. This proves native admission,
  // not the independent installed TypeScript verdict or full app completion.
  const files = ["App", "schema", "operations"].map((name) => ({
    path: `src/${name}.tsx`,
    source: readFileSync(
      new URL(`./fixtures/native-show-values/${name}.tsx.txt`, import.meta.url),
      "utf8",
    ),
  }));
  const pins = {
    programId: "program:native-show-values",
    activationId: "activation:native-show-values",
  };
  const derived = await deriveProject(files, { routing: undefined, artifactPins: pins });
  const project = {
    files: derived.files.map(normalizedSourceFileForDerivedV1),
    autofixCount: derived.autofixCount,
    rewrites: derived.rewrites,
    classDegrades: [],
  };
  const printed = printProject({
    ...project,
    files: project.files.map((file) => ({ ...file, nf: decode(encode(file.nf)) })),
  });
  const reparsed = await deriveProject(
    printed.map((file) => ({ path: file.path, source: file.text })),
    { routing: undefined, artifactPins: pins },
  );
  expect(
    reparsed.files.map(normalizedSourceFileForDerivedV1).map((file) => [file.path, file.nf.id]),
  ).toEqual(project.files.map((file) => [file.path, file.nf.id]));
  const input = await admittedNativeClientInput({
    project,
    projectId: "native-show-values",
    preferredModule: "src/App.tsx",
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions,
  });
  expect(input.revision.declarations.some((row) => row.source.includes("when={false}"))).toBe(true);
});
