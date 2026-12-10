import { describe, expect, it } from "vitest";
import type { HostExecutorsV1 } from "@karst/nf-core";

import {
  createExecutionSelectionStoreV1,
  executionDefaultsKeyV1,
} from "../src/execution-selection-retention";
import { deriveProject } from "../src/project-derive";
import type { ColdFactSnapshot } from "../src/project-revision-preparer";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs";
import { createServerAnalysisRetentionV1 } from "../src/server-analysis-retention";

const BOTH: HostExecutorsV1 = { client: "interpreter", server: "interpreter" };
const SPLIT: HostExecutorsV1 = { client: "interpreter", server: "esm" };

/** Counts by name while `run` executes (the `@karst/crypto/work` sink). */
function counted<T>(run: () => T): {
  readonly value: T;
  readonly counts: ReadonlyMap<string, number>;
} {
  const counts = new Map<string, number>();
  const sink = {
    count: (name: string, amount: number) => {
      counts.set(name, (counts.get(name) ?? 0) + amount);
    },
    span: () => {},
    mark: () => {},
  };
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = sink;
  try {
    return { value: run(), counts };
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
}

describe("retained execution selection per host", () => {
  it("keys the scalar and split defaults apart, so a split successor derives every module again", async () => {
    const project = await deriveProject(
      [
        { path: "app/main.tsx", source: "export default function App() { return <p>main</p>; }" },
        { path: "app/native.ts", source: '"use esm"; export function value() { return 1; }' },
      ],
      { routing: undefined, artifactPins: { programId: "application", activationId: "retention" } },
    );
    // The selection store reads only the configuration and the derived module files.
    const factsOf = (defaultExecutor: HostExecutorsV1) =>
      ({
        admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, defaultExecutor },
        derived: { files: project.files },
      }) as unknown as ColdFactSnapshot;
    const scalar = factsOf(BOTH);
    const split = factsOf(SPLIT);
    expect(executionDefaultsKeyV1(scalar.admissionConfiguration)).not.toBe(
      executionDefaultsKeyV1(split.admissionConfiguration),
    );

    const store = createExecutionSelectionStoreV1(createServerAnalysisRetentionV1());
    const basis = store.of(scalar);
    expect(basis.modules.get("app/main.tsx")?.interpreted).toEqual({ client: true, server: true });
    expect(basis.modules.get("app/native.ts")?.interpreted).toEqual({
      client: false,
      server: false,
    });

    // Unchanged defaults: the basis selection carries without deriving a module.
    const same = counted(() => store.successor(scalar, basis, factsOf(BOTH), []));
    expect(same.counts.get("service.execution-selection.cold")).toBeUndefined();
    expect(same.value.modules).toEqual(basis.modules);

    const changed = counted(() => store.successor(scalar, basis, split, []));
    expect(changed.counts.get("service.execution-selection.cold")).toBe(1);
    expect(changed.value.defaults).toBe(executionDefaultsKeyV1(split.admissionConfiguration));
    expect(changed.value.modules.get("app/main.tsx")?.interpreted).toEqual({
      client: true,
      server: false,
    });
    expect(changed.value.modules.get("app/native.ts")?.interpreted).toEqual({
      client: false,
      server: false,
    });
  });
});
