import { expect, test } from "vitest";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";

test("bare browser prompt reaches native client admission without an authored workaround", async () => {
  const source = `export function App() {
    return <button onClick={() => {
      const next = prompt("Rename task", "Current title");
      if (next?.trim()) console.log(next.trim());
    }}>Rename</button>;
  }`;
  const project = await deriveProject([{ path: "src/App.tsx", source }], {
    routing: undefined,
    artifactPins: {
      programId: "program:browser-prompt",
      activationId: "activation:browser-prompt",
    },
  });
  const client = await admittedNativeClientInput({
    project: {
      files: project.files.map(normalizedSourceFileForDerivedV1),
      autofixCount: project.autofixCount,
      rewrites: project.rewrites,
      classDegrades: [],
    },
    projectId: "browser-prompt",
    admittedServerReferences: project.nativeServerReferences,
    nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
    nativeRouterActions: project.nativeRouterActions,
  });
  expect(
    client.revision.declarations.some((row) => row.source.includes('prompt("Rename task"')),
  ).toBe(true);
});
