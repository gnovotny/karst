import { describe, expect, test } from "vitest";

import {
  admittedHostExecutorsV1,
  effectsAnalysisEnabledV1,
  parseAdmissionConfigurationV1,
  parseHostExecutorsV1,
  resolveModuleExecutionSelection,
  type HostExecutorsV1,
  type ModuleExecutionDirectives,
} from "../src/execution-selection";

const ESM: HostExecutorsV1 = { client: "esm", server: "esm" };
const INTERPRETER: HostExecutorsV1 = { client: "interpreter", server: "interpreter" };
const SPLIT: HostExecutorsV1 = { client: "interpreter", server: "esm" };
const DEFAULTS = Object.freeze({ defaultExecutor: ESM, interpreterProfile: "strict" as const });

describe("module execution selection", () => {
  test("resolves module, program, and project profile precedence without importer state", () => {
    expect(
      resolveModuleExecutionSelection({
        directives: { forceNf: false, forceEsm: false },
        defaults: DEFAULTS,
        sourceOwner: "project",
        programProfile: "relaxed",
      }),
    ).toEqual({
      ok: true,
      selection: { client: "esm", server: "esm", interpreterProfile: "strict" },
    });

    expect(
      resolveModuleExecutionSelection({
        directives: { forceNf: false, forceEsm: false },
        defaults: DEFAULTS,
        sourceOwner: "program",
        programProfile: "relaxed",
      }),
    ).toEqual({
      ok: true,
      selection: { client: "interpreter", server: "interpreter", interpreterProfile: "relaxed" },
    });

    expect(
      resolveModuleExecutionSelection({
        directives: { forceNf: false, forceEsm: false, interpreterProfile: "strict" },
        defaults: DEFAULTS,
        sourceOwner: "program",
        programProfile: "relaxed",
      }),
    ).toEqual({
      ok: true,
      selection: { client: "interpreter", server: "interpreter", interpreterProfile: "strict" },
    });
  });

  test("a default selects each host; an executor directive overrides both hosts of every default", () => {
    const none: ModuleExecutionDirectives = { forceNf: false, forceEsm: false };
    const useEsm: ModuleExecutionDirectives = { forceNf: false, forceEsm: true };
    const useInterpreter: ModuleExecutionDirectives = { forceNf: true, forceEsm: false };
    const hosts = (defaultExecutor: HostExecutorsV1, directives: ModuleExecutionDirectives) => {
      const resolved = resolveModuleExecutionSelection({
        directives,
        defaults: { defaultExecutor, interpreterProfile: "relaxed" },
        sourceOwner: "project",
      });
      if (!resolved.ok) throw new Error(resolved.reason);
      return [resolved.selection.client, resolved.selection.server];
    };
    for (const defaults of [ESM, INTERPRETER, SPLIT]) {
      expect(hosts(defaults, none), JSON.stringify(defaults)).toEqual([
        defaults.client,
        defaults.server,
      ]);
      expect(hosts(defaults, useEsm), JSON.stringify(defaults)).toEqual(["esm", "esm"]);
      expect(hosts(defaults, useInterpreter), JSON.stringify(defaults)).toEqual([
        "interpreter",
        "interpreter",
      ]);
    }
  });

  test("Program source is interpreted on both hosts under every default", () => {
    for (const defaultExecutor of [ESM, INTERPRETER, SPLIT]) {
      expect(
        resolveModuleExecutionSelection({
          directives: { forceNf: false, forceEsm: false },
          defaults: { defaultExecutor, interpreterProfile: "relaxed" },
          sourceOwner: "program",
        }),
      ).toEqual({
        ok: true,
        selection: { client: "interpreter", server: "interpreter", interpreterProfile: "relaxed" },
      });
    }
  });

  test("returns coded refusal facts for conflicting executors and program ESM", () => {
    expect(
      resolveModuleExecutionSelection({
        directives: { forceNf: true, forceEsm: true },
        defaults: DEFAULTS,
        sourceOwner: "project",
      }),
    ).toEqual({ ok: false, reason: "conflicting-execution-directives" });

    expect(
      resolveModuleExecutionSelection({
        directives: { forceNf: false, forceEsm: true },
        defaults: DEFAULTS,
        sourceOwner: "program",
      }),
    ).toEqual({ ok: false, reason: "program-esm-directive" });
  });
});

describe("host executor pairs", () => {
  test("admit the same executor on both hosts and an interpreted client over an ESM server", () => {
    expect(admittedHostExecutorsV1("esm", "esm")).toEqual(ESM);
    expect(admittedHostExecutorsV1("interpreter", "interpreter")).toEqual(INTERPRETER);
    expect(admittedHostExecutorsV1("interpreter", "esm")).toEqual(SPLIT);
    expect(admittedHostExecutorsV1("esm", "interpreter")).toBeUndefined();
    expect(Object.isFrozen(admittedHostExecutorsV1("interpreter", "esm"))).toBe(true);
  });

  test("parse only the closed {client, server} object and refuse the reversed pair", () => {
    expect(parseHostExecutorsV1({ client: "interpreter", server: "esm" })).toEqual(SPLIT);
    expect(parseHostExecutorsV1({ server: "esm", client: "esm" })).toEqual(ESM);
    for (const invalid of [
      { client: "esm", server: "interpreter" },
      "esm",
      { client: "esm" },
      { client: "esm", server: "esm", extra: true },
      { client: "compiled", server: "esm" },
      {
        client: "esm",
        get server() {
          throw new Error("getter must not run");
        },
      },
      null,
    ])
      // oxlint-disable-next-line typescript/no-base-to-string -- JSON.stringify would run the hostile getter
      expect(parseHostExecutorsV1(invalid), String(invalid)).toBeUndefined();
  });
});

describe("AdmissionConfigurationV1 parsing", () => {
  test("keeps a closed routing value and refuses any other routing shape", () => {
    const base = {
      defaultExecutor: ESM,
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    };
    const routing = { directory: "src/routes", pages: "files" };
    const parsed = parseAdmissionConfigurationV1({ ...base, routing });
    expect(parsed).toEqual({ ...base, routing });
    expect(Object.isFrozen(parsed?.routing)).toBe(true);
    expect(
      parseAdmissionConfigurationV1({ ...base, routing: { ...routing, pages: "explicit" } })
        ?.routing?.pages,
    ).toBe("explicit");
    for (const invalid of [
      { directory: "src/routes" },
      { ...routing, extra: true },
      { ...routing, pages: "auto" },
      { ...routing, directory: "src/routes/" },
      { ...routing, directory: "../routes" },
      { ...routing, directory: "src/(group)" },
      { ...routing, directory: "" },
      "src/routes",
    ])
      expect(
        parseAdmissionConfigurationV1({ ...base, routing: invalid }),
        JSON.stringify(invalid),
      ).toBeUndefined();
  });

  test("admits commit only as the non-default autocommit", () => {
    const base = {
      defaultExecutor: INTERPRETER,
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    };
    expect(parseAdmissionConfigurationV1({ ...base, commit: "autocommit" })?.commit).toBe(
      "autocommit",
    );
    expect(parseAdmissionConfigurationV1(base)).not.toHaveProperty("commit");
    expect(parseAdmissionConfigurationV1({ ...base, commit: "transaction" })).toBeUndefined();
  });

  test("returns a frozen normalized value for the exact closed shape", () => {
    const parsed = parseAdmissionConfigurationV1({
      defaultExecutor: INTERPRETER,
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    });
    expect(parsed).toEqual({
      defaultExecutor: INTERPRETER,
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    });
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed?.defaultExecutor)).toBe(true);
    expect(
      parseAdmissionConfigurationV1({ ...parsed, defaultExecutor: SPLIT })?.defaultExecutor,
    ).toEqual(SPLIT);
  });

  test("normalizes authored maps off by omission and retains only an explicit true", () => {
    const base = {
      defaultExecutor: ESM,
      interpreterProfile: "strict",
      ssr: false,
      candidateDiscoveryMode: "nf",
    };
    expect(parseAdmissionConfigurationV1({ ...base, authoredSourceMaps: false })).toEqual(base);
    expect(
      JSON.stringify(parseAdmissionConfigurationV1({ ...base, authoredSourceMaps: false })),
    ).toBe(JSON.stringify(parseAdmissionConfigurationV1(base)));
    expect(parseAdmissionConfigurationV1({ ...base, authoredSourceMaps: true })).toEqual({
      ...base,
      authoredSourceMaps: true,
    });
    expect(parseAdmissionConfigurationV1({ ...base, authoredSourceMaps: "true" })).toBeUndefined();
    expect(
      parseAdmissionConfigurationV1({
        ...base,
        get authoredSourceMaps() {
          throw new Error("getter must not run");
        },
      }),
    ).toBeUndefined();
  });

  test("normalizes the authored node: import opt-in like authored maps", () => {
    const base = {
      defaultExecutor: ESM,
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    };
    expect(parseAdmissionConfigurationV1({ ...base, nodeBuiltinImports: false })).toEqual(base);
    expect(parseAdmissionConfigurationV1({ ...base, nodeBuiltinImports: true })).toEqual({
      ...base,
      nodeBuiltinImports: true,
    });
    expect(
      parseAdmissionConfigurationV1({
        ...base,
        authoredSourceMaps: true,
        nodeBuiltinImports: true,
      }),
    ).toEqual({ ...base, authoredSourceMaps: true, nodeBuiltinImports: true });
    expect(parseAdmissionConfigurationV1({ ...base, nodeBuiltinImports: "true" })).toBeUndefined();
  });

  test("records the database engine only as sqlite", () => {
    const base = {
      defaultExecutor: { client: "esm", server: "esm" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    };
    expect(parseAdmissionConfigurationV1({ ...base, databaseEngine: "sqlite" })).toEqual({
      ...base,
      databaseEngine: "sqlite",
    });
    expect(parseAdmissionConfigurationV1({ ...base, databaseEngine: "postgres" })).toBeUndefined();
    expect(parseAdmissionConfigurationV1({ ...base, databaseEngine: null })).toBeUndefined();
  });

  test("normalizes the attachment-hook opt-in like authored maps", () => {
    const base = {
      defaultExecutor: ESM,
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    };
    expect(parseAdmissionConfigurationV1({ ...base, attachmentHooks: false })).toEqual(base);
    expect(parseAdmissionConfigurationV1({ ...base, attachmentHooks: true })).toEqual({
      ...base,
      attachmentHooks: true,
    });
    expect(
      parseAdmissionConfigurationV1({
        ...base,
        authoredSourceMaps: true,
        nodeBuiltinImports: true,
        attachmentHooks: true,
      }),
    ).toEqual({
      ...base,
      authoredSourceMaps: true,
      nodeBuiltinImports: true,
      attachmentHooks: true,
    });
    expect(parseAdmissionConfigurationV1({ ...base, attachmentHooks: 1 })).toBeUndefined();
  });

  test("records the reactive journal only when it is on, and refuses a non-boolean", () => {
    const base = {
      defaultExecutor: ESM,
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    };
    expect(parseAdmissionConfigurationV1({ ...base, reactiveJournal: false })).toEqual(base);
    expect(parseAdmissionConfigurationV1({ ...base, reactiveJournal: true })).toEqual({
      ...base,
      reactiveJournal: true,
    });
    expect(
      parseAdmissionConfigurationV1({
        ...base,
        attachmentHooks: true,
        runtimeTracking: false,
        reactiveJournal: true,
      }),
    ).toEqual({ ...base, attachmentHooks: true, runtimeTracking: false, reactiveJournal: true });
    expect(parseAdmissionConfigurationV1({ ...base, reactiveJournal: 1 })).toBeUndefined();
  });

  test("records runtime tracking only when it is off, and refuses any other value", () => {
    const base = {
      defaultExecutor: ESM,
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    };
    expect(parseAdmissionConfigurationV1(base)).toEqual(base);
    expect(parseAdmissionConfigurationV1({ ...base, runtimeTracking: false })).toEqual({
      ...base,
      runtimeTracking: false,
    });
    expect(
      parseAdmissionConfigurationV1({ ...base, attachmentHooks: true, runtimeTracking: false }),
    ).toEqual({ ...base, attachmentHooks: true, runtimeTracking: false });
    // Default-on: a recorded `true` is not canonical.
    expect(parseAdmissionConfigurationV1({ ...base, runtimeTracking: true })).toBeUndefined();
    expect(parseAdmissionConfigurationV1({ ...base, runtimeTracking: 0 })).toBeUndefined();
  });

  test("records effects analysis only when it is off, and refuses any other value", () => {
    const base = {
      defaultExecutor: ESM,
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    };
    expect(parseAdmissionConfigurationV1({ ...base, effectsAnalysis: false })).toEqual({
      ...base,
      effectsAnalysis: false,
    });
    expect(
      parseAdmissionConfigurationV1({
        ...base,
        runtimeTracking: false,
        effectsAnalysis: false,
      }),
    ).toEqual({ ...base, runtimeTracking: false, effectsAnalysis: false });
    // Default-on: a recorded `true` is not canonical.
    expect(parseAdmissionConfigurationV1({ ...base, effectsAnalysis: true })).toBeUndefined();
    expect(parseAdmissionConfigurationV1({ ...base, effectsAnalysis: 0 })).toBeUndefined();
    expect(effectsAnalysisEnabledV1(parseAdmissionConfigurationV1(base)!)).toBe(true);
    expect(
      effectsAnalysisEnabledV1(parseAdmissionConfigurationV1({ ...base, effectsAnalysis: false })!),
    ).toBe(false);
  });

  test("normalizes prebuilt catalog CSS and preserves the compiled selection", () => {
    const base = {
      defaultExecutor: ESM,
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "nf",
    };
    expect(parseAdmissionConfigurationV1({ ...base, catalogCss: "prebuilt" })).toEqual(base);
    expect(parseAdmissionConfigurationV1({ ...base, catalogCss: "compiled" })).toEqual({
      ...base,
      catalogCss: "compiled",
    });
    expect(parseAdmissionConfigurationV1({ ...base, catalogCss: true })).toBeUndefined();
    expect(
      parseAdmissionConfigurationV1({
        ...base,
        get catalogCss() {
          throw new Error("getter must not run");
        },
      }),
    ).toBeUndefined();
  });

  test.each([
    [
      "unknown field",
      {
        defaultExecutor: ESM,
        interpreterProfile: "strict",
        ssr: false,
        candidateDiscoveryMode: "nf",
        preview: true,
      },
    ],
    ["missing field", { defaultExecutor: ESM, interpreterProfile: "strict", ssr: false }],
    [
      "invalid executor",
      {
        defaultExecutor: "compiled",
        interpreterProfile: "strict",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
    ],
    [
      "scalar executor",
      {
        defaultExecutor: "esm",
        interpreterProfile: "strict",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
    ],
    [
      "reversed executor pair",
      {
        defaultExecutor: { client: "esm", server: "interpreter" },
        interpreterProfile: "strict",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
    ],
    [
      "open executor object",
      {
        defaultExecutor: { client: "esm", server: "esm", ssr: true },
        interpreterProfile: "strict",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
    ],
    [
      "invalid profile",
      {
        defaultExecutor: ESM,
        interpreterProfile: "balanced",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
    ],
  ])("refuses the closed configuration with %s", (_label, value) => {
    expect(parseAdmissionConfigurationV1(value)).toBeUndefined();
  });
});
