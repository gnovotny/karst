import { describe, expect, test } from "vitest";
import {
  canonicalInstructionSelection,
  instructionSelectionTitle,
  sameInstructionSelection,
  withGroupChoice,
  withOptionToggled,
  parseSettingsCommandResultV1,
  parseSettingsCommandV1,
  parseSettingsLoginAnswerV1,
  parseSettingsLoginEventV2,
  parseSettingsLaunchV1,
  parseSettingsSnapshotV1,
  SETTINGS_INSTRUCTION_SET_DESCRIPTION_MAX,
  SETTINGS_INSTRUCTION_OPTIONS_MAX,
} from "../src/settings-protocol";

test("public settings and login observations reject unexpected fields", () => {
  const snapshot = {
    revision: 1,
    generation: "g1",
    providers: [],
    models: [],
    defaults: {},
    effectiveDefaults: {},
    projectSelection: null,
    launchSelection: { model: "openai-codex/gpt-6-luna", reasoning: "low" },
    running: { status: "stopped" },
    overrides: { defaultModel: false, thinking: false },
    route: { settings: "ok", requested: null },
    classifier: {
      settings: "ok",
      helpers: false,
      spellCheck: true,
      nextSteps: false,
      chatTitles: false,
      provider: "typesafe",
      model: "jev-latest",
      models: [{ provider: "typesafe", id: "jev-latest", name: "Jev" }],
      credential: "none",
    },
  };
  expect(parseSettingsSnapshotV1(snapshot)).toEqual(snapshot);
  const model = {
    provider: "p",
    id: "m",
    name: "Model",
    thinkingLevels: ["low", "high"],
  };
  expect(parseSettingsSnapshotV1({ ...snapshot, models: [model] }).models).toEqual([model]);
  expect(() =>
    parseSettingsSnapshotV1({ ...snapshot, models: [{ ...model, thinkingLevels: ["unknown"] }] }),
  ).toThrow();
  expect(() =>
    parseSettingsSnapshotV1({ ...snapshot, models: [{ ...model, thinkingLevels: [] }] }),
  ).toThrow();
  // The snapshot carries credential presence only; a key field or an unknown route, provider or presence value is refused.
  expect(() =>
    parseSettingsSnapshotV1({
      ...snapshot,
      classifier: { ...snapshot.classifier, apiKey: "sentinel-secret" },
    }),
  ).toThrow();
  expect(() =>
    parseSettingsSnapshotV1({
      ...snapshot,
      classifier: { ...snapshot.classifier, credential: "sentinel-secret" },
    }),
  ).toThrow();
  expect(() =>
    parseSettingsSnapshotV1({
      ...snapshot,
      classifier: { ...snapshot.classifier, route: "agent" },
    }),
  ).toThrow();
  expect(() =>
    parseSettingsSnapshotV1({
      ...snapshot,
      classifier: { ...snapshot.classifier, provider: "anthropic" },
    }),
  ).toThrow();
  expect(
    parseSettingsSnapshotV1({
      ...snapshot,
      classifier: {
        ...snapshot.classifier,
        provider: "cloudflare-workers-ai",
        credential: "unknown",
      },
    }).classifier,
  ).toMatchObject({ provider: "cloudflare-workers-ai", credential: "unknown" });
  expect(() => parseSettingsSnapshotV1({ ...snapshot, classifier: undefined })).toThrow();
  const bad = {
    settings: "unreadable",
    provider: "typesafe",
    model: "jev-latest",
    models: [],
    helpers: false,
    spellCheck: true,
    nextSteps: false,
    chatTitles: false,
    credential: "none",
    code: "KST_CLASSIFIER_SETTINGS_UNREADABLE",
  };
  expect(parseSettingsSnapshotV1({ ...snapshot, classifier: bad }).classifier).toEqual(bad);
  expect(() =>
    parseSettingsSnapshotV1({ ...snapshot, classifier: { ...bad, code: undefined } }),
  ).toThrow();
  const { nextSteps: _nextSteps, ...withoutNextSteps } = bad;
  expect(() => parseSettingsSnapshotV1({ ...snapshot, classifier: withoutNextSteps })).toThrow();
  expect(() =>
    parseSettingsSnapshotV1({
      ...snapshot,
      classifier: { ...snapshot.classifier, code: "KST_CLASSIFIER_SETTINGS_UNREADABLE" },
    }),
  ).toThrow();
  expect(() => parseSettingsSnapshotV1({ ...snapshot, credential: "sentinel-secret" })).toThrow();
  // Provider kinds are a set of agent and classifier; classifier models name a classifier provider.
  const provider = { id: "p", label: "P", methods: [], credential: "none" };
  expect(
    parseSettingsSnapshotV1({
      ...snapshot,
      providers: [{ ...provider, kinds: ["agent", "classifier"] }],
    }).providers[0]?.kinds,
  ).toEqual(["agent", "classifier"]);
  for (const kinds of [["image"], ["agent", "agent"], ["agent,classifier"], undefined]) {
    expect(() =>
      parseSettingsSnapshotV1({ ...snapshot, providers: [{ ...provider, kinds }] }),
    ).toThrow();
  }
  expect(() =>
    parseSettingsSnapshotV1({
      ...snapshot,
      classifier: {
        ...snapshot.classifier,
        models: [{ provider: "anthropic", id: "m", name: "M" }],
      },
    }),
  ).toThrow();
  expect(() =>
    parseSettingsSnapshotV1({
      ...snapshot,
      classifier: { ...snapshot.classifier, models: undefined },
    }),
  ).toThrow();
  // The route block: a saved route or null (unset, which runs agent); unreadable carries KST_CLASSIFIER_SETTINGS_UNREADABLE.
  expect(
    parseSettingsSnapshotV1({
      ...snapshot,
      route: { settings: "ok", requested: "classifier-only" },
    }).route,
  ).toEqual({ settings: "ok", requested: "classifier-only" });
  expect(() =>
    parseSettingsSnapshotV1({ ...snapshot, route: { ...snapshot.route, requested: "pi" } }),
  ).toThrow();
  expect(() =>
    parseSettingsSnapshotV1({
      ...snapshot,
      route: { ...snapshot.route, default: "agent" },
    }),
  ).toThrow();
  expect(
    parseSettingsSnapshotV1({
      ...snapshot,
      route: {
        settings: "unreadable",
        requested: null,
        code: "KST_CLASSIFIER_SETTINGS_UNREADABLE",
      },
    }).route.code,
  ).toBe("KST_CLASSIFIER_SETTINGS_UNREADABLE");
  expect(() =>
    parseSettingsSnapshotV1({
      ...snapshot,
      route: { settings: "unreadable", requested: null },
    }),
  ).toThrow();
  expect(() => parseSettingsSnapshotV1({ ...snapshot, route: undefined })).toThrow();
  expect(() =>
    parseSettingsSnapshotV1({
      ...snapshot,
      providers: [
        { id: "p", label: "P", methods: [], credential: "unknown", token: "sentinel-secret" },
      ],
    }),
  ).toThrow();
  expect(() =>
    parseSettingsLoginEventV2(
      {
        revision: 1,
        attemptId: "a",
        kind: "notify",
        message: "Open provider",
        token: "sentinel-secret",
      },
      "a",
    ),
  ).toThrow();
  expect(() =>
    parseSettingsLoginEventV2({ revision: 2, attemptId: "other", kind: "waiting" }, "a"),
  ).toThrow();
});

test("a select login prompt carries each option's id and label", () => {
  const select = (options: unknown) => ({
    revision: 2,
    attemptId: "a",
    kind: "prompt",
    promptId: "a:1",
    promptType: "select",
    message: "Select Anthropic login method:",
    options,
  });
  const options = [
    { id: "browser", label: "Browser" },
    { id: "copy_code", label: "Copy code" },
  ];
  expect(parseSettingsLoginEventV2(select(options), "a")).toEqual(select(options));
  // No option, none listed, options on a text prompt, ids alone, an option with an extra field or
  // an earlier revision: refused.
  expect(() => parseSettingsLoginEventV2(select([]), "a")).toThrow();
  expect(() => parseSettingsLoginEventV2(select(undefined), "a")).toThrow();
  expect(() =>
    parseSettingsLoginEventV2({ ...select(options), promptType: "text" }, "a"),
  ).toThrow();
  expect(() => parseSettingsLoginEventV2(select(["browser", "copy_code"]), "a")).toThrow();
  expect(() =>
    parseSettingsLoginEventV2(select([{ id: "browser", label: "Browser", hint: "x" }]), "a"),
  ).toThrow();
  expect(() => parseSettingsLoginEventV2({ ...select(options), revision: 1 }, "a")).toThrow();
});

test("commands validate exactly; answers remain private", () => {
  expect(() =>
    parseSettingsCommandV1({ revision: 1, id: "one", op: "save-defaults", provider: "p" }),
  ).toThrow();
  expect(
    parseSettingsLoginAnswerV1({
      revision: 1,
      attemptId: "a",
      promptId: "p",
      value: "sentinel-secret",
    }).value,
  ).toBe("sentinel-secret");
  expect(() =>
    parseSettingsLoginAnswerV1({
      revision: 1,
      attemptId: "a",
      promptId: "p",
      value: "secret",
      extra: true,
    }),
  ).toThrow();
});

test("apply names the conversation whose live child it updates; other ops name none", () => {
  expect(
    parseSettingsCommandV1({ revision: 1, id: "one", op: "apply", conversationId: "c1" }),
  ).toEqual({ revision: 1, id: "one", op: "apply", conversationId: "c1" });
  expect(() => parseSettingsCommandV1({ revision: 1, id: "one", op: "apply" })).toThrow();
  expect(() =>
    parseSettingsCommandV1({ revision: 1, id: "one", op: "apply", conversationId: "" }),
  ).toThrow();
  expect(() =>
    parseSettingsCommandV1({
      revision: 1,
      id: "one",
      op: "logout",
      provider: "p",
      conversationId: "c1",
    }),
  ).toThrow();
});

test("the classifier command validates exactly and carries no credential", () => {
  const save = {
    revision: 1,
    id: "one",
    op: "save-classifier",
    provider: "openrouter",
    model: "typesafe/jev-1.13",
    helpers: true,
    spellCheck: false,
    nextSteps: true,
    chatTitles: true,
  };
  expect(parseSettingsCommandV1(save).op).toBe("save-classifier");
  for (const model of [undefined, "", 7])
    expect(() => parseSettingsCommandV1({ ...save, model })).toThrow();
  expect(() => parseSettingsCommandV1({ ...save, route: "agent" })).toThrow();
  expect(() => parseSettingsCommandV1({ ...save, provider: "anthropic" })).toThrow();
  const { provider: _provider, ...withoutProvider } = save;
  expect(() => parseSettingsCommandV1(withoutProvider)).toThrow();
  expect(() => parseSettingsCommandV1({ ...save, helpers: "yes" })).toThrow();
  expect(() => parseSettingsCommandV1({ ...save, nextSteps: "yes" })).toThrow();
  const { nextSteps: _nextSteps, ...withoutNextSteps } = save;
  expect(() => parseSettingsCommandV1(withoutNextSteps)).toThrow();
  expect(() => parseSettingsCommandV1({ ...save, sessionRoutes: {} })).toThrow();
  expect(() => parseSettingsCommandV1({ ...save, apiKey: "sentinel-secret" })).toThrow();
  expect(() =>
    parseSettingsCommandV1({ revision: 1, id: "one", op: "remove-classifier-key" }),
  ).toThrow();
});

test("the route command saves a route or clears it to the default", () => {
  const save = { revision: 1, id: "one", op: "save-route", route: "classifier-only" };
  expect(parseSettingsCommandV1(save)).toEqual(save);
  expect(parseSettingsCommandV1({ ...save, route: null })).toEqual({ ...save, route: null });
  expect(() => parseSettingsCommandV1({ ...save, route: "pi" })).toThrow();
  expect(() => parseSettingsCommandV1({ revision: 1, id: "one", op: "save-route" })).toThrow();
  expect(() => parseSettingsCommandV1({ ...save, provider: "openrouter" })).toThrow();
});

test("the Karst key commands carry a pasted key or a row id, and the reply lists rows without keys", () => {
  const base = { revision: 1, id: "one" };
  expect(parseSettingsCommandV1({ ...base, op: "karst-keys" })).toEqual({
    ...base,
    op: "karst-keys",
  });
  expect(() => parseSettingsCommandV1({ ...base, op: "karst-keys", key: "k" })).toThrow();
  const add = { ...base, op: "add-karst-key", key: "sk-or-v1-abc" };
  expect(parseSettingsCommandV1(add)).toEqual(add);
  expect(() => parseSettingsCommandV1({ ...add, key: "" })).toThrow();
  expect(() => parseSettingsCommandV1({ ...add, key: "k".repeat(513) })).toThrow();
  const remove = { ...base, op: "remove-karst-key", keyId: "pKbTB60A-mcXbhCZ" };
  expect(parseSettingsCommandV1(remove)).toEqual(remove);
  expect(() => parseSettingsCommandV1({ ...base, op: "remove-karst-key" })).toThrow();
  const row = { id: "pKbTB60A-mcXbhCZ", label: "sk-or-v1-abc...123", remaining: 4.2, active: true };
  const reply = {
    ...base,
    ok: true,
    status: "saved",
    karstKeys: [row, { ...row, remaining: null }, { ...row, remaining: null, refused: true }],
  };
  expect(parseSettingsCommandResultV1(reply, "one")).toEqual(reply);
  expect(() =>
    parseSettingsCommandResultV1({ ...reply, karstKeys: [{ ...row, refused: false }] }, "one"),
  ).toThrow();
  expect(() =>
    parseSettingsCommandResultV1({ ...reply, karstKeys: [{ ...row, key: "sk-or-v1-abc" }] }, "one"),
  ).toThrow();
});

test("the launch read carries the project route, null when route.json is unreadable", () => {
  const launch = {
    revision: 1,
    launchSelection: { model: "openai-codex/gpt-6-luna", reasoning: "low" },
    classifier: null,
    instructionSets: { projectDefault: [], options: [], groups: [] },
  };
  expect(parseSettingsLaunchV1({ ...launch, route: "classifier-only" }).route).toBe(
    "classifier-only",
  );
  expect(parseSettingsLaunchV1({ ...launch, route: null }).route).toBeNull();
  expect(() => parseSettingsLaunchV1(launch)).toThrow(TypeError);
  expect(() => parseSettingsLaunchV1({ ...launch, route: "project" })).toThrow(TypeError);
});

test("the launch read names the saved classifier model, null while none is configured", () => {
  const launch = {
    revision: 1,
    launchSelection: { model: "openai-codex/gpt-6-luna", reasoning: "low" },
    route: "classifier-only",
    instructionSets: { projectDefault: [], options: [], groups: [] },
  };
  const classifier = { provider: "openrouter", model: "typesafe/jev-1.13" };
  expect(parseSettingsLaunchV1({ ...launch, classifier }).classifier).toEqual(classifier);
  expect(parseSettingsLaunchV1({ ...launch, classifier: null }).classifier).toBeNull();
  for (const bad of [
    undefined,
    { ...classifier, provider: "anthropic" },
    { ...classifier, model: "" },
    { ...classifier, name: "Jev" },
  ])
    expect(
      () => parseSettingsLaunchV1({ ...launch, classifier: bad }),
      JSON.stringify(bad),
    ).toThrow(TypeError);
});

test("the launch read offers the instruction options and groups, and the project's selection", () => {
  const launch = {
    revision: 1,
    launchSelection: { model: "openai-codex/gpt-6-luna", reasoning: "low" },
    route: "agent",
    classifier: null,
  };
  const groups = [
    { id: "approach", title: "Approach", none: { title: "Balanced", description: "Both." } },
  ];
  const options = [
    { id: "assembler", description: "Templates first.", group: "approach" },
    { id: "coder", description: "Hand-written.", group: "approach" },
    { id: "probing", description: "Asks first." },
  ];
  const sets = { projectDefault: ["coder", "probing"], options, groups };
  expect(parseSettingsLaunchV1({ ...launch, instructionSets: sets }).instructionSets).toEqual(sets);
  const empty = { projectDefault: [], options: [], groups: [] };
  expect(parseSettingsLaunchV1({ ...launch, instructionSets: empty }).instructionSets).toEqual(
    empty,
  );
  for (const instructionSets of [
    undefined,
    { projectDefault: [], options },
    { ...sets, projectDefault: "coder" },
    { ...sets, projectDefault: ["other"] },
    { ...sets, projectDefault: ["probing", "coder"] },
    { ...sets, projectDefault: ["assembler", "coder"] },
    { ...sets, projectDefault: ["probing", "probing"] },
    { ...sets, options: [options[2], options[2]] },
    { ...sets, options: [{ id: "probing" }] },
    { ...sets, options: [{ ...options[2], extra: 1 }] },
    { ...sets, options: [{ ...options[2], group: "style" }] },
    { ...sets, groups: [...groups, groups[0]] },
    { ...sets, groups: [{ ...groups[0], none: { title: "Balanced" } }] },
    { ...sets, extra: 1 },
    {
      ...sets,
      options: [
        ...options,
        { id: "long", description: "d".repeat(SETTINGS_INSTRUCTION_SET_DESCRIPTION_MAX + 1) },
      ],
    },
    {
      projectDefault: [],
      groups: [],
      options: Array.from({ length: SETTINGS_INSTRUCTION_OPTIONS_MAX + 1 }, (_, at) => ({
        id: `v-${String(at)}`,
        description: "An option.",
      })),
    },
  ])
    expect(
      () => parseSettingsLaunchV1({ ...launch, instructionSets }),
      JSON.stringify(instructionSets),
    ).toThrow(TypeError);
});

describe("an instruction selection", () => {
  const sets = {
    groups: [
      { id: "approach", title: "Approach", none: { title: "Balanced", description: "Both." } },
    ],
    options: [
      { id: "assembler", description: "a", group: "approach" },
      { id: "coder", description: "c", group: "approach" },
      { id: "prepared", description: "p" },
      { id: "probing", description: "q" },
    ],
  };

  test("reads as each group's choice, then each checked option", () => {
    expect(instructionSelectionTitle(sets, [])).toBe("Balanced");
    expect(instructionSelectionTitle(sets, ["probing", "coder"])).toBe("Coder · Probing");
    expect(instructionSelectionTitle(sets, ["prepared"])).toBe("Balanced · Prepared");
    expect(instructionSelectionTitle({ options: [], groups: [] }, [])).toBe("Default");
    // An option the reply no longer lists (withdrawn since the chat chose it) still shows.
    expect(instructionSelectionTitle(sets, ["coder", "terse"])).toBe("Coder · Terse");
    expect(instructionSelectionTitle({ options: [], groups: [] }, ["terse"])).toBe("Terse");
  });

  test("is canonical when sorted, known, distinct and one per group", () => {
    expect(canonicalInstructionSelection(sets, ["probing", "coder"])).toEqual(["coder", "probing"]);
    expect(canonicalInstructionSelection(sets, ["terse"])).toBe(
      'instruction option "terse" is not registered',
    );
    expect(canonicalInstructionSelection(sets, ["probing", "probing"])).toBe(
      'instruction option "probing" is selected twice',
    );
    expect(canonicalInstructionSelection(sets, ["coder", "assembler"])).toBe(
      'instruction options "coder" and "assembler" are both in group "approach"; select one',
    );
    expect(sameInstructionSelection(["coder", "probing"], ["probing", "coder"])).toBe(true);
    expect(sameInstructionSelection(["coder"], ["coder", "probing"])).toBe(false);
  });

  test("changes by a checkbox toggle or a group choice, staying sorted", () => {
    expect(withOptionToggled(["coder"], "probing")).toEqual(["coder", "probing"]);
    expect(withOptionToggled(["coder", "probing"], "probing")).toEqual(["coder"]);
    expect(withGroupChoice(sets, ["coder", "probing"], "approach", "assembler")).toEqual([
      "assembler",
      "probing",
    ]);
    expect(withGroupChoice(sets, ["coder", "probing"], "approach", null)).toEqual(["probing"]);
    expect(withGroupChoice(sets, ["probing"], "approach", "coder")).toEqual(["coder", "probing"]);
  });
});

test("a snapshot's auth status is optional and closed", () => {
  const snapshot = {
    revision: 1,
    generation: "g1",
    providers: [],
    models: [],
    defaults: {},
    effectiveDefaults: {},
    projectSelection: null,
    launchSelection: { model: "openai-codex/gpt-6-luna", reasoning: "low" },
    running: { status: "stopped" },
    overrides: { defaultModel: false, thinking: false },
    route: { settings: "ok", requested: null },
    classifier: {
      settings: "ok",
      helpers: false,
      spellCheck: true,
      nextSteps: false,
      chatTitles: false,
      provider: "typesafe",
      model: "jev-latest",
      models: [],
      credential: "none",
    },
  };
  const auth = {
    lines: ["auth: gates Helm"],
    collections: { open: ["orders"], ruled: 2 },
  };
  expect(parseSettingsSnapshotV1({ ...snapshot, auth })).toEqual({ ...snapshot, auth });
  expect(
    parseSettingsSnapshotV1({ ...snapshot, auth: { ...auth, collections: null } }).auth,
  ).toEqual({ ...auth, collections: null });
  expect(parseSettingsSnapshotV1({ ...snapshot, auth: { ...auth, omitted: 400 } }).auth).toEqual({
    ...auth,
    omitted: 400,
  });
  // No rule, some and all.
  for (const collections of [
    { open: ["a", "b"], ruled: 0 },
    { open: ["orders"], ruled: 2 },
    { open: [], ruled: 3 },
  ]) {
    expect(parseSettingsSnapshotV1({ ...snapshot, auth: { ...auth, collections } }).auth).toEqual({
      ...auth,
      collections,
    });
  }
  expect(parseSettingsSnapshotV1(snapshot)).not.toHaveProperty("auth");
  for (const bad of [
    { ...auth, extra: 1 },
    { lines: auth.lines },
    { ...auth, lines: [1] },
    { ...auth, collections: "orders" },
    { ...auth, collections: ["orders"] },
    { ...auth, collections: { open: ["orders"] } },
    { ...auth, collections: { open: ["orders"], ruled: -1 } },
    { ...auth, collections: { open: [1], ruled: 0 } },
    { ...auth, collections: { open: [], ruled: 0, extra: 1 } },
    { ...auth, omitted: 0 },
    { ...auth, omitted: "3" },
    null,
  ]) {
    expect(() => parseSettingsSnapshotV1({ ...snapshot, auth: bad })).toThrow();
  }
});
