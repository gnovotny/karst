import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { deriveProject, normalizedSourceFileForDerivedV1 } from "../src/project-derive";

const pins = { programId: "program:action-results", activationId: "activation:action-results" };

function sourceFor(expression: string) {
  return `import { action, useAction } from "@solidjs/router";
export async function addProject(name: string): Promise<{ id: string }> {
  "use server";
  return { id: name };
}
const add = action(addProject);
export function App() {
  const run = useAction(add);
  async function createProject() {
    const result = ${expression};
    return result;
  }
  return <button onClick={() => void createProject()}>Add</button>;
}`;
}

test.each(['run("new")', 'await run("new")', 'await (run("new"))'])(
  "action invocation result %s retains the invocation witness without callable transfer",
  async (expression) => {
    const source = sourceFor(expression);
    const project = await deriveProject([{ path: "src/App.tsx", source }], {
      routing: undefined,
      artifactPins: pins,
    });
    const calls = project.nativeSolidDataCompileWitness!.actionUses.filter(
      (use) => use.kind === "call",
    );
    expect(calls.map((use) => source.slice(use.source.start, use.source.end))).toEqual([
      'run("new")',
    ]);
    const client = await admittedNativeClientInput({
      project: {
        files: project.files.map(normalizedSourceFileForDerivedV1),
        autofixCount: project.autofixCount,
        rewrites: project.rewrites,
        classDegrades: [],
      },
      projectId: "action-results",
      admittedServerReferences: project.nativeServerReferences,
      nativeSolidDataProjection: project.nativeSolidDataCompileWitness,
      nativeRouterActions: project.nativeRouterActions,
    });
    expect(client.revision.declarations.some((row) => row.source.includes("const result ="))).toBe(
      true,
    );
  },
);

test.each(["await run", "{ run }"])(
  "storing an invoker as %s still refuses callable transfer",
  async (expression) => {
    await expect(
      deriveProject([{ path: "src/App.tsx", source: sourceFor(expression) }], {
        routing: undefined,
        artifactPins: pins,
      }),
    ).rejects.toMatchObject({
      code: "KST_ACTION_TRANSFER_UNSUPPORTED",
      fault: "user",
      params: { reason: "unsupported-transfer" },
    });
  },
);

test("the recovered tracker retains its action result and exact invocation occurrences", async () => {
  const source = readFileSync(
    new URL("./fixtures/recovered-tracker/action-result-App.tsx.txt", import.meta.url),
    "utf8",
  );
  const sources = [
    { path: "src/App.tsx", source },
    ...["operations", "schema"].map((name) => ({
      path: `src/${name}.tsx`,
      source: readFileSync(
        new URL(
          `../../project-service/test/fixtures/abstract-value-keys/1ab197/${name}.tsx.txt`,
          import.meta.url,
        ),
        "utf8",
      ),
    })),
  ];
  const project = await deriveProject(sources, { routing: undefined, artifactPins: pins });
  const calls = project.nativeSolidDataCompileWitness!.actionUses.filter(
    (use) => use.kind === "call",
  );
  expect(
    calls.filter(
      (use) => source.slice(use.source.start, use.source.end) === "runAddProject(projectName())",
    ),
  ).toHaveLength(1);
  expect(calls).toHaveLength(5);
});
