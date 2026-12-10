import { readFileSync } from "node:fs";
import { afterAll, expect, test } from "vitest";
import { installedCheckerVerdicts } from "../../ts-checker/test/installed-checker-fixture";
import { componentResultVerdictInput } from "../src/component-result-verdict";
import { deriveProject } from "../src/project-derive";

const runner = installedCheckerVerdicts();
afterAll(() => runner.close());

test.each([
  ['"loading"', true],
  ["{read()}", true],
  ['{["one", <span>two</span>]}', true],
  ["{() => <span>later</span>}", false],
  ["{{ arbitrary: true }}", false],
  ["{(error: () => unknown, reset: () => void) => <span>error</span>}", false],
])("installed Solid types decide fallback %s compatibility", async (fallback, accepted) => {
  const source = `import { Show, For, Switch, Loading } from "solid-js";
export function App(props: { ready: boolean }) {
  function read() { return "loading"; }
  return <main>
    <Show when={props.ready} fallback=${fallback}><span>ready</span></Show>
    <For each={[1]} fallback=${fallback}>{item => <span>{item}</span>}</For>
    <Switch fallback=${fallback}><span>ready</span></Switch>
    <Loading fallback=${fallback}><span>ready</span></Loading>
  </main>;
}`;
  const project = await deriveProject([{ path: "src/App.tsx", source }]);
  const verdict = await runner.verdict(componentResultVerdictInput(project));
  expect(verdict.ok, JSON.stringify(verdict.diagnostics)).toBe(accepted);
  if (!accepted)
    expect(verdict.diagnostics).toContainEqual(
      expect.objectContaining({ code: "KST_TYPE_ERROR", fault: "user" }),
    );
});

test("the exact initial tracker reaches installed Solid diagnostics after its string fallback and action result admit", async () => {
  const sources = [
    {
      path: "src/App.tsx",
      source: readFileSync(
        new URL("./fixtures/recovered-tracker/initial-App.tsx.txt", import.meta.url),
        "utf8",
      ),
    },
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
  const project = await deriveProject(sources, {
    routing: undefined,
    artifactPins: {
      programId: "program:initial-tracker",
      activationId: "activation:initial-tracker",
    },
  });
  expect(
    project.nativeSolidDataCompileWitness!.actionUses.filter((use) => use.kind === "call"),
  ).toHaveLength(5);
  const verdict = await runner.verdict(componentResultVerdictInput(project));
  expect(verdict.ok).toBe(false);
  expect(verdict.diagnostics).toContainEqual(
    expect.objectContaining({ code: "KST_TYPE_ERROR", fault: "user" }),
  );
  expect(
    verdict.diagnostics.some((diagnostic) => diagnostic.message?.includes("classList")),
    JSON.stringify(verdict.diagnostics),
  ).toBe(true);
});
