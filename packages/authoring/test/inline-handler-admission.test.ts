import { afterAll, expect, test } from "vitest";
import { installedCheckerVerdicts } from "../../ts-checker/test/installed-checker-fixture";
import { componentResultVerdictInput } from "../src/component-result-verdict";
import { deriveProject } from "../src/project-derive";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish";
import { retainedCompiledCallableNodesOf } from "./retained-closure-test-support";

// One installed checker for the file.
const runner = installedCheckerVerdicts();
afterAll(() => runner.close());

const sourceOf = (parameters: string) => `
function TaskList(props: { onToggle: (id: string, done: boolean) => void }) {
  return <button onClick={() => props.onToggle("task", true)}>Toggle</button>;
}
export function Tasks() {
  let selected = "";
  let completed = false;
  return <TaskList onToggle={async (${parameters}) => {
    selected = id;
    completed = done;
    await Promise.resolve();
  }} />;
}
`;

test("multi-parameter component callbacks survive derive and installed type admission", async () => {
  for (const parameters of ["id, done", "id: string, done: boolean", "id: number, done: boolean"]) {
    const project = await deriveProject([{ path: "app/main.tsx", source: sourceOf(parameters) }]);
    const module = project.files[0]!.module;
    const retained = [...retainedCompiledCallableNodesOf(module)].filter(
      (node) => node.kind === "Arrow" && node.children[0]!.children.length === 2,
    );
    expect(retained).toHaveLength(1);
    expect(retained[0]!.atoms).toEqual(["async"]);
    const verdict = await runner.verdict(componentResultVerdictInput(project));
    if (parameters.includes("number")) {
      expect(verdict.ok).toBe(false);
      expect(verdict.diagnostics).toContainEqual(
        expect.objectContaining({ code: "KST_TYPE_ERROR", fault: "user" }),
      );
    } else {
      expect(verdict.ok, JSON.stringify(verdict.diagnostics)).toBe(true);
    }
  }
});

const memberSource = (sorter: string) => `
function make() { return { setSort: (${sorter}) => { console.log(column); } }; }
function Child(props: { onSortChange: (column: string) => void }) {
  return <button onClick={() => props.onSortChange("name")}>Sort</button>;
}
export function Table() {
  const api = { press: () => console.log("pressed") };
  const table = make();
  return <div>
    <button onClick={api.press}>Go</button>
    <Child onSortChange={table.setSort} />
  </div>;
}
`;

test("a member of a local object survives derive as the authored handler value and installed type admission", async () => {
  for (const sorter of ["column: string", "column: number"]) {
    const project = await deriveProject([{ path: "app/main.tsx", source: memberSource(sorter) }]);
    const file = project.files[0]!;
    // Each member handler is retained at its authored evaluation site: no binding route, no lift.
    const retained = [...(file.module.retainedCompiledExpressions ?? [])].filter(
      (node) => node.kind === "Member",
    );
    expect(retained.map((node) => `${node.children[0]!.atoms[0]}.${node.atoms[0]}`).sort()).toEqual(
      ["api.press", "table.setSort"],
    );
    expect(file.module.bindings).toEqual([]);
    await expect(
      buildPartitionedVersionArtifact({
        project,
        tenantId: "tenant-member-handler",
        profile: BOUNDED_SERVER_NF_PROFILE,
        base: { modulePath: file.path, imports: file.imports },
      }),
    ).resolves.toBeDefined();
    const verdict = await runner.verdict(componentResultVerdictInput(project));
    if (sorter.includes("number")) {
      expect(verdict.ok).toBe(false);
      expect(verdict.diagnostics).toContainEqual(
        expect.objectContaining({ code: "KST_TYPE_ERROR", fault: "user" }),
      );
    } else {
      expect(verdict.ok, JSON.stringify(verdict.diagnostics)).toBe(true);
    }
  }
});
