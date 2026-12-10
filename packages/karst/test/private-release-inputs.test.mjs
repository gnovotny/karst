import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "vitest";
import {
  assertPrivateInputOrigins,
  assertTrackedInputs,
  REPO_ROOT,
} from "../scripts/assemble-release.mjs";

test("release assembly names the repair for an untracked catalog input", async () => {
  const directory = await mkdtemp(join(REPO_ROOT, "packages/catalog/test/.release-input-"));
  const file = join(directory, "new-component.tsx");
  const path = relative(REPO_ROOT, file);
  try {
    await writeFile(file, "export const NewComponent = () => <div />;\n");
    await assert.rejects(
      assertPrivateInputOrigins(
        { inputs: { [path]: {} } },
        { privateWorkspaceOrigins: ["catalog"] },
        "selected-commit",
      ),
      (error) => {
        assert.match(error.message, /private input is not tracked at selected-commit/u);
        assert.ok(
          error.message.includes(`${path}; stage the path or mark it with git add -N ${path}`),
        );
        return true;
      },
    );
    assert.deepEqual(
      await assertPrivateInputOrigins(
        {
          inputs: {
            "packages/catalog/src/index.ts": {},
          },
        },
        { privateWorkspaceOrigins: ["catalog"] },
        "selected-commit",
      ),
      ["catalog"],
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("start --watch takes an untracked input and records it; a reuse without it refuses", async () => {
  const directory = await mkdtemp(join(REPO_ROOT, "packages/catalog/test/.release-input-"));
  const file = join(directory, "new-component.tsx");
  const path = relative(REPO_ROOT, file);
  const ignored = join(directory, "ignored.log");
  const census = { privateWorkspaceOrigins: ["catalog"] };
  try {
    await writeFile(file, "export const NewComponent = () => <div />;\n");
    await writeFile(join(directory, ".gitignore"), "ignored.log\n");
    await writeFile(ignored, "");
    const untracked = new Set();
    const inputs = { [path]: {}, "packages/catalog/src/index.ts": {} };
    assert.deepEqual(
      await assertPrivateInputOrigins({ inputs }, census, "selected-commit", untracked),
      ["catalog"],
    );
    assert.deepEqual([...untracked], [path]);
    // What the marker recorded gives a strict start the refusal a strict build gives.
    const cold = await assertPrivateInputOrigins({ inputs }, census, "selected-commit").catch(
      (error) => error,
    );
    assert.throws(() => assertTrackedInputs([...untracked], "selected-commit"), {
      message: cold.message,
    });
    assertTrackedInputs(["packages/catalog/src/index.ts"], "selected-commit");
    // The source digest leaves ignored files out, so no build may take one.
    await assert.rejects(
      assertPrivateInputOrigins(
        { inputs: { [relative(REPO_ROOT, ignored)]: {} } },
        census,
        "selected-commit",
        untracked,
      ),
      /private input is not tracked/u,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
