import { describe, expect, test } from "vitest";

import { CATALOG_CAPABILITIES, solidCatalogKnowledge } from "@karst/catalog/solid-knowledge";

import {
  GuidanceCompositionError,
  catalogKnowledgeProjectionAdapter,
  composeGuidanceServing,
  generatedGuidanceProjectionAdapter,
  type GuidanceProjectionAdapter,
} from "../src/guidance-serving";
import { explainForPosture, projectionFor } from "../src/serving";
import {
  serveGuidance as readGuidance,
  preCapabilityProjection as unfilteredGuidance,
} from "../src/serving";

const getGuidance = (topic: string, section?: string) =>
  readGuidance(topic, section, unfilteredGuidance());
import { GUIDANCE, GUIDANCE_VERSION } from "../src/guidance.gen";

// Conformance family: section-scoped guidance serving.
// A topic request returns the topic + its version; a (topic, section)
// request returns ONLY that heading-prefixed slice; an unknown topic OR
// section misses with KST_GUIDANCE_TOPIC_NOT_FOUND whose params list what is available.

describe("getGuidance — topic serving + version", () => {
  test("a known topic returns its text and the bundle version", () => {
    const r = getGuidance("solid");
    if ("diagnostic" in r) throw new Error("expected text");
    expect(typeof r.text).toBe("string");
    expect(r.text.length).toBeGreaterThan(0);
    expect(typeof r.version).toBe("string");
    expect(r.version.length).toBeGreaterThan(0);
  });
});

describe("getGuidance — section scoping returns only the named slice", () => {
  test("a (topic, section) request returns just that section", () => {
    const whole = getGuidance("solid");
    const controlFlow = getGuidance("solid", "Control-flow components");
    if ("diagnostic" in whole || "diagnostic" in controlFlow) throw new Error("expected text");
    expect(controlFlow.text).toBe(
      GUIDANCE.solid.sections.find((section) => section.heading === "Control-flow components")!
        .text,
    );
    expect(controlFlow.text.length).toBeLessThan(whole.text.length);
    expect(controlFlow.version).toBe(whole.version);
  });
});

describe("composed guidance section names", () => {
  const section = (name: string) => ({ name, text: () => `text of ${name}` });
  const serving = composeGuidanceServing([
    {
      id: "probe",
      topics: [
        {
          topic: "t",
          purpose: "probe",
          version: "v",
          text: "# t",
          sections: [
            section("Signals & memos"),
            section("Effects"),
            section("DOM elements, refs, and classes"),
            section("Visual direction"),
            section("Layout"),
            section("Images"),
            section("family/formisch"),
          ],
        },
      ],
    },
  ]);
  const textOf = (name: string) => {
    const served = serving.serve("t", name);
    return "diagnostic" in served ? served.diagnostic.code : served.text;
  };

  // Names the live brief's agents sent, each costing a call before this.
  test.each([
    ["State: Signals & memos", "Signals & memos"],
    ["State, read: Signals & memos", "Signals & memos"],
    ["Markup, DOM elements, refs, and classes", "DOM elements, refs, and classes"],
    ["Markup: DOM elements, refs, and classes", "DOM elements, refs, and classes"],
    ["visual direction", "Visual direction"],
    ["layout", "Layout"],
    ["component/formisch", "family/formisch"],
  ])("%s serves %s", (request, name) => {
    expect(textOf(request)).toBe(`text of ${name}`);
  });

  // Serving one of these would silently drop what else was asked for.
  test.each([
    "Signals & memos; Effects",
    "State, read: Signals & memos; Effects",
    "Layout, Images",
    "visual direction, layout, accessibility and images",
    "State",
    "signals",
  ])("%s stays a miss", (request) => {
    expect(textOf(request)).toBe("KST_GUIDANCE_TOPIC_NOT_FOUND");
  });
});

describe("getGuidance — misses mint KST_GUIDANCE_TOPIC_NOT_FOUND (choose-available-topic)", () => {
  test("an unknown topic lists the available topics", () => {
    const r = getGuidance("stdlib");
    if (!("diagnostic" in r)) throw new Error("expected diagnostic");
    expect(r.diagnostic.code).toBe("KST_GUIDANCE_TOPIC_NOT_FOUND");
    expect(r.diagnostic.repair!.id).toBe("choose-available-topic");
    expect(r.diagnostic.repair!.params?.["topic"]).toBe("stdlib");
    const available = r.diagnostic.repair!.params?.["available"] as string[];
    expect(Array.isArray(available)).toBe(true);
    expect(available).toContain("solid");
    expect([...available]).toEqual([...available].sort());
  });

  test("an unknown section lists the topic's available sections", () => {
    const r = getGuidance("solid", "nonsense");
    if (!("diagnostic" in r)) throw new Error("expected diagnostic");
    expect(r.diagnostic.code).toBe("KST_GUIDANCE_TOPIC_NOT_FOUND");
    expect(r.diagnostic.repair!.params?.["topic"]).toBe("nonsense");
    const available = r.diagnostic.repair!.params?.["available"] as string[];
    expect(available).toEqual([
      "Actions & optimistic",
      "Advanced / escape hatches",
      "Async",
      "Context, components, lazy",
      "Control-flow components",
      "DOM elements, refs, and classes",
      "Effects",
      "Environment variables",
      "Props",
      "Routing and page navigation",
      "Signals & memos",
      "Stores",
      "What changed from 1.x (the AI footgun list)",
    ]);
  });

  test("a prototype-chain topic misses while a real topic still resolves", () => {
    const inherited = getGuidance("constructor");
    expect("diagnostic" in inherited).toBe(true);
    if ("diagnostic" in inherited) {
      expect(inherited.diagnostic.code).toBe("KST_GUIDANCE_TOPIC_NOT_FOUND");
      expect(inherited.diagnostic.repair?.params?.["topic"]).toBe("constructor");
    }

    expect(getGuidance("solid")).toMatchObject({
      text: expect.any(String),
      version: expect.any(String),
    });
  });
});

const OPEN_POSTURE = {
  authEnabled: true,
  storageEnabled: true,
  authSignup: "invite",
} as const;

const CATALOG_POLICY = {
  prompt: { mode: "omitted" },
  retrieval: { enabled: true },
  capabilities: CATALOG_CAPABILITIES,
} as const;

describe("immutable guidance composition", () => {
  test("explicit retrieval of the auth sections delivers their compiled text", () => {
    const projection = projectionFor(OPEN_POSTURE);
    const sections = projection.topics.get("auth")!.sections;
    const serving = composeGuidanceServing([generatedGuidanceProjectionAdapter(projection)]);
    const closed = composeGuidanceServing([
      generatedGuidanceProjectionAdapter(
        projectionFor({ ...OPEN_POSTURE, authEnabled: false, storageEnabled: false }),
      ),
    ]);
    for (const heading of ["access rules", "people"]) {
      const expected = sections.find((section) => section.heading === heading)!;
      expect(serving.serve("auth", heading)).toEqual({
        text: expected.text,
        version: GUIDANCE_VERSION,
        posture: { authEnabled: true, blobStorageEnabled: true, authSignup: "invite" },
      });
      expect(closed.serve("auth", heading)).toHaveProperty("diagnostic");
    }
  });

  test("server guidance whole-topic and every section match the projection bytes", () => {
    const projection = projectionFor(OPEN_POSTURE);
    const expected = projection.topics.get("data");
    if (expected === undefined) throw new Error("data projection is missing");
    expect(expected.sections.map((section) => section.heading)).toContain("starting data");
    const serving = composeGuidanceServing([generatedGuidanceProjectionAdapter(projection)]);

    expect(serving.serve("data")).toEqual({
      text: expected.text,
      version: GUIDANCE_VERSION,
      posture: { authEnabled: true, blobStorageEnabled: true, authSignup: "invite" },
    });
    for (const section of expected.sections) {
      expect(serving.serve("data", section.heading)).toEqual({
        text: section.text,
        version: GUIDANCE_VERSION,
        posture: { authEnabled: true, blobStorageEnabled: true, authSignup: "invite" },
      });
    }
  });

  test("a closed posture withholds only the gated sections and matches remaining bytes", () => {
    const closedPosture = { ...OPEN_POSTURE, authEnabled: false, storageEnabled: false } as const;
    const projection = projectionFor(closedPosture);
    const openProjection = projectionFor(OPEN_POSTURE);
    const expected = projection.topics.get("programs");
    const openExpected = openProjection.topics.get("programs");
    if (expected === undefined) throw new Error("programs projection is missing");
    if (openExpected === undefined) throw new Error("programs projection is missing");
    const gated = ["Request identity", "Server storage"];
    expect(openExpected.sections.map((section) => section.heading)).toEqual(
      expect.arrayContaining(gated),
    );
    expect(expected.sections.map((section) => section.heading)).toEqual(
      openExpected.sections
        .map((section) => section.heading)
        .filter((heading) => !gated.includes(heading)),
    );
    const serving = composeGuidanceServing([generatedGuidanceProjectionAdapter(projection)]);

    expect(serving.serve("programs")).toEqual({
      text: expected.text,
      version: GUIDANCE_VERSION,
      posture: { authEnabled: false, blobStorageEnabled: false, authSignup: "invite" },
    });
    for (const section of expected.sections) {
      expect(serving.serve("programs", section.heading)).toEqual({
        text: section.text,
        version: GUIDANCE_VERSION,
        posture: { authEnabled: false, blobStorageEnabled: false, authSignup: "invite" },
      });
    }
    expect(serving.serve("programs", "Request identity")).toMatchObject({
      diagnostic: { code: "KST_GUIDANCE_TOPIC_NOT_FOUND" },
    });
  });

  test("adapts generated guidance with exact section lookup and its corpus version", () => {
    const projection = projectionFor(OPEN_POSTURE);
    const serving = composeGuidanceServing([generatedGuidanceProjectionAdapter(projection)]);
    const advertisement = serving.topics.find((topic) => topic.sections.length > 0)!;
    const exact = serving.serve(advertisement.topic, advertisement.sections[0]);
    expect(exact).toMatchObject({
      version: expect.any(String),
      posture: { authEnabled: true, blobStorageEnabled: true, authSignup: "invite" },
    });

    const prefix = advertisement.sections[0]!.slice(0, 2);
    if (prefix === advertisement.sections[0]) return;
    expect(serving.serve(advertisement.topic, prefix)).toMatchObject({
      diagnostic: {
        code: "KST_GUIDANCE_TOPIC_NOT_FOUND",
        repair: { params: { topic: prefix, available: advertisement.sections } },
      },
    });
  });

  test("adapts catalog index, exact detail, export alias, and projection response version", () => {
    const projection = solidCatalogKnowledge.project(CATALOG_POLICY);
    const serving = composeGuidanceServing([catalogKnowledgeProjectionAdapter(projection)]);

    expect(serving.topicNames).toEqual(["catalog"]);
    expect(serving.topics[0]?.sections).toContain("family/dialog/full");
    expect(serving.serve("catalog")).toMatchObject({
      text: expect.stringContaining("component/dialog"),
      version: projection.id,
    });
    for (const section of ["component/dialog", "Button"]) {
      const expected = projection.guidance(section);
      if (!expected.ok) throw new Error(`missing catalog section ${section}`);
      expect(serving.serve("catalog", section)).toEqual({
        text: expected.text,
        version: projection.id,
      });
    }
  });

  test("serves a view composite's copy text by exact name without advertising it", () => {
    const projection = solidCatalogKnowledge.project(CATALOG_POLICY);
    const serving = composeGuidanceServing([catalogKnowledgeProjectionAdapter(projection)]);
    const section = "component/RecordListView/source";
    const expected = projection.guidance(section);
    if (!expected.ok) throw new Error(`missing catalog section ${section}`);
    expect(serving.serve("catalog", section)).toEqual({
      text: expected.text,
      version: projection.id,
    });
    expect(serving.serve("catalog", "component/record-list-view/source")).toEqual(
      serving.serve("catalog", section),
    );
    expect(serving.topics[0]?.sections).not.toContain(section);
    expect(serving.serve("catalog", "component/Missing/source")).toMatchObject({
      diagnostic: { code: "KST_GUIDANCE_TOPIC_NOT_FOUND" },
    });
  });

  test("a catalog read naming no section answers the directory, and a miss still finds the index", () => {
    const projection = solidCatalogKnowledge.project(CATALOG_POLICY);
    const serving = composeGuidanceServing([
      catalogKnowledgeProjectionAdapter(projection, () => "the directory"),
    ]);

    expect(serving.serve("catalog")).toEqual({ text: "the directory", version: projection.id });
    expect(serving.serve("catalog", "directory")).toEqual(serving.serve("catalog"));
    expect(serving.serve("component/dialog-content")).toMatchObject({
      diagnostic: { repair: { params: { taughtBy: "catalog" } } },
    });
  });

  test.each(["abridged", "omitted"] as const)(
    "serves explicit full component and utility APIs in %s mode",
    (mode) => {
      const projection = solidCatalogKnowledge.project({
        prompt: { mode },
        retrieval: { enabled: true },
        capabilities: CATALOG_CAPABILITIES,
      });
      const serving = composeGuidanceServing([catalogKnowledgeProjectionAdapter(projection)]);
      for (const section of [
        "component/dialog-content/full",
        "utility/cn/full",
        "family/dialog/full",
      ]) {
        expect(serving.topics[0]?.sections).toContain(section);
        const expected = projection.guidance(section);
        if (!expected.ok) throw new Error(`missing catalog section ${section}`);
        expect(serving.serve("catalog", section)).toEqual({
          text: expected.text,
          version: projection.id,
        });
      }
      const component = serving.serve("catalog", "component/dialog-content/full");
      if ("diagnostic" in component) throw new Error("missing full component API");
      expect(component.text).toContain("DialogContentPublicProps");
      expect(component.text).not.toContain("export declare const Button:");
      const family = serving.serve("catalog", "family/dialog/full");
      if ("diagnostic" in family) throw new Error("missing full family API");
      expect(family.text).toContain("export declare const DialogTrigger:");
      expect(family.text).toContain("export declare const DialogContent:");
    },
  );

  test("every catalog section and export alias of the generated knowledge serves text", () => {
    const projection = solidCatalogKnowledge.project(CATALOG_POLICY);
    const serving = composeGuidanceServing([catalogKnowledgeProjectionAdapter(projection)]);
    const aliases = [
      ...solidCatalogKnowledge.runtimeMembership.components,
      ...solidCatalogKnowledge.runtimeMembership.utilities,
    ];
    const sections = [...serving.topics[0]!.sections, ...aliases];
    expect(sections.length).toBeGreaterThan(300);
    for (const section of sections) {
      expect(serving.serve("catalog", section), section).toHaveProperty("text");
    }
  });

  test("renders a function section on first request and once", () => {
    let renders = 0;
    const serving = composeGuidanceServing([
      {
        id: "lazy",
        topics: [
          {
            topic: "lazy",
            version: "v1",
            text: "whole",
            sections: [{ name: "one", text: () => `first ${++renders}` }],
          },
        ],
      },
    ]);
    expect(renders).toBe(0);
    expect(serving.serve("lazy", "one")).toEqual({ text: "first 1", version: "v1" });
    expect(serving.serve("lazy", "one")).toEqual({ text: "first 1", version: "v1" });
    expect(renders).toBe(1);
  });

  test("composes both real adapters into one sorted immutable advertised roster", () => {
    const projection = solidCatalogKnowledge.project(CATALOG_POLICY);
    const serving = composeGuidanceServing([
      generatedGuidanceProjectionAdapter(projectionFor(OPEN_POSTURE)),
      catalogKnowledgeProjectionAdapter(projection),
    ]);

    expect(serving.topicNames).toContain("catalog");
    expect(serving.topicNames).toContain("storage");
    expect(serving.topicNames).toEqual([...serving.topicNames].sort());
    expect(Object.isFrozen(serving)).toBe(true);
    expect(Object.isFrozen(serving.topics)).toBe(true);
    expect(Object.isFrozen(serving.topicNames)).toBe(true);
  });

  test("mints coded unknown-topic and unknown-section repairs from the composed roster", () => {
    const projection = solidCatalogKnowledge.project(CATALOG_POLICY);
    const serving = composeGuidanceServing([catalogKnowledgeProjectionAdapter(projection)]);
    expect(serving.serve("missing")).toMatchObject({
      diagnostic: {
        code: "KST_GUIDANCE_TOPIC_NOT_FOUND",
        repair: { params: { topic: "missing", available: ["catalog"] } },
      },
    });
    const ambiguous = serving.serve("catalog", "dialog");
    if (!("diagnostic" in ambiguous)) throw new Error("expected ambiguous diagnostic");
    expect(ambiguous.diagnostic).toMatchObject({
      code: "KST_GUIDANCE_TOPIC_NOT_FOUND",
      repair: { params: { topic: "dialog" } },
    });
    expect(ambiguous.diagnostic.repair?.params?.["available"]).toEqual([
      "component/dialog",
      "family/dialog",
    ]);
  });

  // A catalog miss once listed all ~900 section names: 12,548 characters per refusal.
  test("a section miss in a long roster names the closest five and how to list them all", () => {
    const projection = solidCatalogKnowledge.project(CATALOG_POLICY);
    const serving = composeGuidanceServing([catalogKnowledgeProjectionAdapter(projection)]);
    const miss = serving.serve("catalog", "component/field-input");
    expect(miss).toEqual({
      diagnostic: {
        code: "KST_GUIDANCE_TOPIC_NOT_FOUND",
        message:
          'unknown guidance section "component/field-input"; `available` lists close names. For the full directory, call get_guidance {"topic": "catalog"} with no section, then ask for a section by export name (TextField) or family id (family/text-field).',
        repair: {
          id: "choose-available-topic",
          params: {
            topic: "component/field-input",
            available: [
              "component/number-field-input",
              "component/otp-field-input",
              "component/text-field-input",
              "component/field",
              "family/field",
            ],
          },
        },
      },
    });
    expect(JSON.stringify(miss).length).toBeLessThan(600);
    // No name shares a word with the request: none is offered. A namespace word (`component`,
    // `family`, `full`) is no shared word: `component/modal` once offered motion, markdown, menubar.
    for (const request of ["zzz", "component/modal"])
      expect(serving.serve("catalog", request)).toMatchObject({
        diagnostic: { repair: { params: { topic: request, available: [] } } },
      });
  });

  test("refuses duplicate topic ownership before producing a surface", () => {
    const adapter = catalogKnowledgeProjectionAdapter(
      solidCatalogKnowledge.project(CATALOG_POLICY),
    );
    expect(() => composeGuidanceServing([adapter, adapter])).toThrowError(
      expect.objectContaining<Partial<GuidanceCompositionError>>({
        failure: "duplicate-topic",
        subject: "catalog",
      }),
    );
  });

  test("snapshots adapter records at composition", () => {
    const sections = [{ name: "one", text: "first" }];
    const topics = [
      {
        topic: "mutable",
        version: "v1",
        text: "whole",
        sections,
      },
    ];
    const adapter: GuidanceProjectionAdapter = { id: "mutable", topics };
    const serving = composeGuidanceServing([adapter]);
    sections[0]!.text = "changed";
    sections.push({ name: "two", text: "second" });
    topics[0]!.text = "changed whole";

    expect(serving.serve("mutable")).toEqual({ text: "whole", version: "v1" });
    expect(serving.serve("mutable", "one")).toEqual({ text: "first", version: "v1" });
    expect(serving.serve("mutable", "two")).toMatchObject({
      diagnostic: { code: "KST_GUIDANCE_TOPIC_NOT_FOUND" },
    });
  });

  test("a disabled neutral catalog projection contributes no advertised topic", () => {
    const projection = solidCatalogKnowledge.project({
      prompt: { mode: "omitted" },
      retrieval: { enabled: false },
      capabilities: CATALOG_CAPABILITIES,
    });
    const serving = composeGuidanceServing([catalogKnowledgeProjectionAdapter(projection)]);
    expect(serving.topicNames).toEqual([]);
    expect(serving.serve("catalog")).toMatchObject({
      diagnostic: { code: "KST_GUIDANCE_TOPIC_NOT_FOUND", repair: { params: { available: [] } } },
    });
  });
});

// A deployment with authentication off serves the storage projection.
test("storage guidance is available without authentication", () => {
  const projection = projectionFor({ ...OPEN_POSTURE, authEnabled: false });
  const serving = composeGuidanceServing([generatedGuidanceProjectionAdapter(projection)]);
  expect(serving.serve("storage")).toMatchObject({
    text: projection.topics.get("storage")!.text,
    posture: { authEnabled: false, blobStorageEnabled: true },
  });
});

describe("auth disabled: no rule forms are served", () => {
  // Storage on, so the storage topic's sentence about rules is in what is served.
  const off = projectionFor({ authEnabled: false, storageEnabled: true, authSignup: "invite" });
  const served = (projection: typeof off) =>
    [...projection.topics].map(([topic, { text }]) => `# topic ${topic}\n${text}`).join("\n");
  // Whitespace-tolerant: a reformat of the guidance must not turn this absence check into a pass.
  const RULE_FORMS = [
    /\baccess:\s*\{/u,
    /"\$userId"/u,
    /\bownerField:\s*"/u,
    /\bcontains:\s*"/u,
    /\{\s*role:/u,
    /\bread:\s*"/u,
    /asSystem/u,
    /auth\.roles/u,
    /KST_ACCESS_RULE_DENIED/u,
    /KST_FIELD_ACCESS_DENIED/u,
    /KST_OWNER_FIELD_DENIED/u,
  ];

  test("no rule form is served with auth disabled", () => {
    for (const form of RULE_FORMS) expect(served(off), String(form)).not.toMatch(form);
  });

  // Live run (terra, maker-workshops): get_guidance server-operations "authentication and
  // authorization" with accounts off listed only server-operations' sections.
  test("a miss naming sign-in says topic auth exists and needs accounts on; other misses do not", () => {
    const serving = composeGuidanceServing([generatedGuidanceProjectionAdapter(off)]);
    const hint =
      "Topic auth covers sign-in and accounts; it is hidden because accounts are off. Accounts need `auth.enabled: true` in karst.config.json and a restart, which only the user can make.";
    for (const [topic, section] of [
      ["server-operations", "authentication and authorization"],
      ["data", "login"],
      ["server-operations", "OAuth providers"],
      ["data", "user accounts"],
      ["auth", undefined],
    ] as const) {
      const miss = serving.serve(topic, section);
      if (!("diagnostic" in miss)) throw new Error(`${topic} ${section} served`);
      expect(miss.diagnostic.message).toContain(` ${hint}`);
      expect(miss.diagnostic.repair?.params).toMatchObject({ hidden: "auth" });
    }
    for (const [topic, section] of [
      ["server-operations", "authors"],
      ["data", "accounting"],
    ] as const) {
      const miss = serving.serve(topic, section);
      if (!("diagnostic" in miss)) throw new Error(`${topic} ${section} served`);
      expect(miss.diagnostic.message).not.toContain("Topic auth");
      expect(miss.diagnostic.repair?.params).not.toHaveProperty("hidden");
    }
    // With accounts on, the topic is served and a miss names nothing hidden.
    const on = composeGuidanceServing([
      generatedGuidanceProjectionAdapter(projectionFor(OPEN_POSTURE)),
    ]);
    const miss = on.serve("server-operations", "authentication and authorization");
    if (!("diagnostic" in miss)) throw new Error("served");
    expect(miss.diagnostic.repair?.params).not.toHaveProperty("hidden");
  });

  test("the KST_COLLECTION_ACCESS_INVALID series stays explainable: a refusal the agent receives must explain", () => {
    // KST_COLLECTION_ACCESS_INVALID, KST_AS_SYSTEM_REFUSED (strict-module) and KST_CURRENT_USER_PROVIDER_MISSING (exports) are raised with auth disabled too.
    // The others need rules to bind, but gating them would classify every end-user identity row (`requires`).
    for (const code of [
      "KST_COLLECTION_ACCESS_INVALID",
      "KST_ACCESS_RULE_DENIED",
      "KST_FIELD_ACCESS_DENIED",
      "KST_OWNER_FIELD_DENIED",
      "KST_AS_SYSTEM_REFUSED",
      "KST_CURRENT_USER_PROVIDER_MISSING",
      "KST_WORKER_INVOCATION_ACCESS_MISSING",
    ]) {
      expect(explainForPosture(code, off), code).toMatchObject({ code });
    }
  });
});
