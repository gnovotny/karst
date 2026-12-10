import { createConnection } from "node:net";
import type { Duplex } from "node:stream";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpError, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServerForSurface } from "@karst/authoring-surface/mcp-server-for-surface";
import { jsonDomainMcpResultV1 } from "@karst/authoring-surface/authoring-results-v2";
import type { ToolSurface } from "@karst/authoring-surface/final-authoring-surface";
import { authoredSiteHandleTag, formatAuthoredSiteHandle } from "@karst/atlas";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import {
  createSourceTargetToolSurfaceV1,
  type SourceTargetResolveTargetPortV1,
} from "@karst/authoring-surface/source-target-tools";
import type { ProtocolHost } from "@karst/authoring-surface/final-protocol-host";
import { compileAgentPrompt } from "@karst/authoring-surface/agent-prompt-compiler";
import { PROMPT_BLOCK_SEPARATOR } from "../../authoring-surface/src/prompt-fragment";
import { PROMPT_FRAGMENTS } from "../../authoring-surface/src/prompt-fragments.gen";
import { projectionFor } from "../../authoring-surface/src/serving";
import {
  bindProjectAgentComposition,
  compileConversationGrant,
  createProjectAgentCompositionMaterial,
} from "../src/agent-composition.js";
import { conversationPolicyV1 } from "../src/conversation-policy.js";
import { validateKarstConfiguration } from "../src/definition.js";
import {
  createClassifierClient,
  CLASSIFIER_CONFIGURATION,
  type ClassifierConfiguration,
} from "@karst/classifier/client";
import { classifierStoresIn, savePiApiKey } from "./helpers/classifier-test-stores.js";
import { DEFAULT_CLASSIFIER_SETTINGS } from "@karst/classifier/settings-store";
import { createServingClassifierV1, type ClassifierStores } from "../src/classifier-stores.js";
import {
  CLASSIFIER_WIRE_LOG_MAX_BYTES,
  CLASSIFIER_WIRE_LOG_ROTATED_FILE,
  classifierWireLogLocation,
} from "@karst/classifier/wire-log";
import {
  createResolveTargetPortV1,
  resolveTargetOverServingV1,
  resolveTargetOverflowsV1,
} from "@karst/classifier/resolve-target";
import { createProjectSourceTargetAdapterV1 } from "../src/project-source-target.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import {
  decodeProjectAgentHandshakeReply,
  decodeProjectControlReply,
  encodeProjectAgentHandshake,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  type ProjectControlRequest,
} from "../src/control-protocol.js";
import {
  encodeProjectMcpSocketFrame,
  ProjectMcpFrameDecoder,
  type ProjectMcpSocketEnvelopeV1,
} from "../src/mcp-framing.js";
import { sourceTargetHostFixture } from "./source-target-host-fixture.js";
import {
  historySourcedFixture,
  startHistorySourcedRuntime,
  waitForServed,
} from "./history-sourced-fixture.js";
import { apiKeySelection } from "./helpers/api-key-selection.js";

const SOURCE = [
  "export const LIMIT = 3;",
  "export function Card() {",
  '  const label = "Hello";',
  '  return <section><h2 title="old">{label}</h2><button>Archive</button></section>;',
  "}",
  "",
].join("\n");
const KEY = "conversation";
let invocationIndex = 0;
const context = () => ({
  revision: 1 as const,
  transport: "mcp" as const,
  invocationId: `ati1_b3:${(++invocationIndex).toString(16).padStart(32, "0")}` as const,
  attachment: { revision: 1 as const, client: "other" as const, key: KEY },
});
/** The whole result; the model's text omits its envelope. */
const unwrap = (value: unknown) =>
  (value as { structuredContent: Record<string, any> }).structuredContent;

type Probabilities = (
  criteria: Readonly<Record<string, string | null>>,
  question: string,
) => Record<string, number>;
/** The key whose option is labelled `label` (the first line of its criterion). */
const keyOf = (criteria: Readonly<Record<string, string | null>>, label: string) => {
  const found = Object.entries(criteria).find(([, criterion]) =>
    criterion?.split("\n")[0]!.includes(` ${label} in `),
  );
  if (found === undefined) throw new Error(`no option is labelled ${label}`);
  return found[0];
};

/** A real classifier client over a scripted fetch that answers the one Choice of each resolve_target request. */
function scriptedClassifier(
  script: Probabilities | (() => Response),
  limits: Partial<ClassifierConfiguration> = {},
) {
  const requests: {
    questions: Record<string, { instructions: string; criteria: Record<string, string | null> }>;
    state: unknown;
  }[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(init!.body as string) as (typeof requests)[number];
    requests.push(body);
    if (script.length === 0) return (script as () => Response)();
    const [id, question] = Object.entries(body.questions)[0]!;
    const criteria = question.criteria;
    const given = (script as Probabilities)(criteria, id);
    const probabilities = Object.fromEntries(
      Object.keys(criteria).map((key) => [key, given[key] ?? 0]),
    );
    const choice = Object.entries(probabilities).sort((left, right) => right[1] - left[1])[0]![0];
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers: {
          [id]: { type: "choice", choice, confidence: probabilities[choice], probabilities },
        },
        usage: { input_tokens: 10, output_tokens: 1 },
      }),
      { status: 200 },
    );
  }) as typeof globalThis.fetch;
  return {
    requests,
    fetch,
    client: createClassifierClient({
      selection: apiKeySelection("test-key"),
      fetch,
      egressAvailable: true,
      configuration: { ...CLASSIFIER_CONFIGURATION, ...limits },
    }),
  };
}

async function programTarget(port: SourceTargetResolveTargetPortV1, source = SOURCE) {
  const h = sourceTargetHostFixture();
  const saved = await h.coordinator.mutate({
    invocationId: `ati1_b3:${"f".repeat(32)}`,
    attachmentKey: KEY,
    basis: h.basis,
    adapter: SOURCE_EDIT_ADAPTER_V2,
    request: { files: [{ kind: "write", path: h.path, source }] },
  });
  expect(saved.status, JSON.stringify(saved)).toBe("saved");
  // A program conversation's surface: an omitted target is the program at the retained basis.
  const surface = createSourceTargetToolSurfaceV1({
    host: h.sourceTargetHost,
    resolveTarget: port,
    scope: { defaultTarget: h.target, projectTarget: true, admit: async () => undefined },
  });
  const call = async (name: string, args: Record<string, unknown>) =>
    unwrap(await surface.call(name, args, context()));
  return { ...h, savedBasis: saved.savedBasis!, surface, call };
}

/** Calls through an MCP SDK client, which checks every structured result against the tool's outputSchema. */
async function decodedCalls(
  surface: ToolSurface,
  exercise: (call: (args: Record<string, unknown>) => Promise<unknown>) => Promise<void>,
) {
  const server = createMcpServerForSurface(surface);
  const client = new Client({ name: "resolve-target-test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const spec = (await client.listTools()).tools.find((tool) => tool.name === "resolve_target");
    expect(spec?.outputSchema).toBeDefined();
    await exercise(async (args) => {
      const { invocationId, attachment } = context();
      return (
        await client.callTool({
          name: "resolve_target",
          arguments: args,
          _meta: {
            "io.karst/invocation": { revision: 1, id: invocationId },
            "io.karst/attachment": attachment,
          },
        })
      ).structuredContent;
    });
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

/** The core section resolve-target's paragraphs gated on advertising `tool` (prompts/core.md), as they render. */
function coreRulesOf(tool: string): string {
  return PROMPT_FRAGMENTS["core:resolve-target"]
    .filter((paragraph) =>
      paragraph.when.some(
        (condition) => "tool" in condition && condition.tool === tool && condition.present,
      ),
    )
    .map((paragraph) => paragraph.text)
    .join(PROMPT_BLOCK_SEPARATOR);
}

describe("resolve_target on a program target", () => {
  it("decodes resolved, ambiguous, none-fits and refused results against its output schema", async () => {
    let answer: Probabilities = (criteria) => ({ [keyOf(criteria, "<button>")]: 0.85, none: 0.05 });
    const classifier = scriptedClassifier((criteria, question) => answer(criteria, question));
    const h = await programTarget(createResolveTargetPortV1({ client: classifier.client }));
    let corrupt = false;
    const surface: ToolSurface = {
      ...h.surface,
      async call(name, args, invocation, signal) {
        const result = await h.surface.call(name, args, invocation, signal);
        if (!corrupt) return result;
        const value = unwrap(result);
        value.matches[0].probability = 2;
        return jsonDomainMcpResultV1(value);
      },
    };
    await decodedCalls(surface, async (call) => {
      const args = { description: "the archive button", kind: "jsx-site", module: h.path };
      expect(await call(args)).toMatchObject({
        outcome: "resolved",
        matches: [{ label: "<button>" }],
      });
      answer = (criteria) => ({
        [keyOf(criteria, "<button>")]: 0.4,
        [keyOf(criteria, "<h2>")]: 0.3,
      });
      expect(await call(args)).toMatchObject({
        outcome: "ambiguous",
        matches: [{ label: "<button>" }, { label: "<h2>" }],
      });
      answer = () => ({ none: 0.9 });
      expect(await call(args)).toMatchObject({ outcome: "none-fits", matches: [] });
      expect(await call({ description: "" })).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
      });
      answer = (criteria) => ({ [keyOf(criteria, "<button>")]: 0.85 });
      corrupt = true;
      await expect(call(args)).rejects.toBeInstanceOf(McpError);
    });
  });

  it("returns the classifier's ranked choice as an address at the retained basis", async () => {
    const classifier = scriptedClassifier((criteria) => ({
      [keyOf(criteria, "<button>")]: 0.85,
      [keyOf(criteria, "<h2>")]: 0.05,
      none: 0.05,
    }));
    const h = await programTarget(createResolveTargetPortV1({ client: classifier.client }));
    const result = await h.call("resolve_target", {
      description: "the archive button",
      kind: "jsx-site",
      module: h.path,
    });
    expect(result, JSON.stringify(result)).toMatchObject({
      outcome: "resolved",
      decidedBy: "classifier",
      noneFits: 0.05,
      offered: 3,
      basis: h.savedBasis,
      matches: [
        {
          kind: "jsx-site",
          label: "<button>",
          probability: 0.85,
          module: { path: h.path },
          component: { kind: "component", path: h.path, name: "Card" },
        },
      ],
    });
    expect(classifier.requests).toHaveLength(1);
    const criteria = classifier.requests[0]!.questions.target!.criteria;
    expect(Object.keys(criteria)).toEqual(["c1", "c2", "c3", "none"]);
    // The description's words order the options: the section holding the button, the button, then the heading.
    expect(keyOf(criteria, "<button>")).toBe("c2");
    expect(classifier.requests[0]!.questions.target!.instructions).toContain(
      "choose the innermost element that the description names",
    );
    expect(classifier.requests[0]!.state).toEqual({ description: "the archive button" });

    const address = result.matches[0].address as string;
    expect(typeof address).toBe("string");
  });

  it("answers none-fits, and ambiguous with the top two when no site reaches 0.5", async () => {
    const none = scriptedClassifier((criteria) => ({ [keyOf(criteria, "<h2>")]: 0.1, none: 0.8 }));
    const h = await programTarget(createResolveTargetPortV1({ client: none.client }));
    expect(
      await h.call("resolve_target", { description: "the footer", module: h.path }),
    ).toMatchObject({ outcome: "none-fits", decidedBy: "classifier", matches: [], noneFits: 0.8 });

    const tie = scriptedClassifier((criteria) => ({
      [keyOf(criteria, "<h2>")]: 0.3,
      [keyOf(criteria, "<button>")]: 0.4,
      none: 0.1,
    }));
    const tied = await programTarget(createResolveTargetPortV1({ client: tie.client }));
    const result = await tied.call("resolve_target", {
      description: "the card's control",
      kind: "jsx-site",
      module: tied.path,
    });
    expect(result).toMatchObject({
      outcome: "ambiguous",
      decidedBy: "classifier",
      noneFits: 0.1,
      matches: [
        { label: "<button>", probability: 0.4 },
        { label: "<h2>", probability: 0.3 },
      ],
    });

    // A low top probability is ambiguous even when the runner-up is far behind.
    let answer: Probabilities = (criteria) => ({
      [keyOf(criteria, "<button>")]: 0.45,
      [keyOf(criteria, "<h2>")]: 0.05,
      none: 0.02,
    });
    const low = scriptedClassifier((criteria, question) => answer(criteria, question));
    const lowTarget = await programTarget(createResolveTargetPortV1({ client: low.client }));
    const args = { description: "the control", kind: "jsx-site", module: lowTarget.path };
    expect(await lowTarget.call("resolve_target", args)).toMatchObject({
      outcome: "ambiguous",
      matches: [
        { label: "<button>", probability: 0.45 },
        { label: "<h2>", probability: 0.05 },
      ],
    });
    // "none" among the top two is dropped, whether it is first or second.
    answer = (criteria) => ({
      [keyOf(criteria, "<button>")]: 0.4,
      none: 0.35,
      [keyOf(criteria, "<h2>")]: 0.1,
    });
    const second = await lowTarget.call("resolve_target", args);
    expect(second).toMatchObject({
      outcome: "ambiguous",
      noneFits: 0.35,
      matches: [{ label: "<button>", probability: 0.4 }],
    });
    expect(second.matches).toHaveLength(1);
    answer = (criteria) => ({
      none: 0.45,
      [keyOf(criteria, "<h2>")]: 0.3,
      [keyOf(criteria, "<button>")]: 0.1,
    });
    const first = await lowTarget.call("resolve_target", args);
    expect(first).toMatchObject({
      outcome: "ambiguous",
      noneFits: 0.45,
      matches: [{ label: "<h2>", probability: 0.3 }],
    });
    expect(first.matches).toHaveLength(1);
  });

  it("decides an address handle or unique exact name without the classifier and refuses unusable addresses", async () => {
    const classifier = scriptedClassifier(() => {
      throw new Error("The classifier must not be asked");
    });
    const h = await programTarget(createResolveTargetPortV1({ client: classifier.client }));
    const named = await h.call("resolve_target", { description: "Card", kind: "component" });
    expect(named).toMatchObject({
      outcome: "resolved",
      decidedBy: "name",
      noneFits: null,
      offered: 0,
      matches: [{ kind: "component", label: "Card", probability: 1 }],
    });
    const handle = named.matches[0].address as string;
    // An address is decided before the kind and module filters narrow the candidates.
    expect(await h.call("resolve_target", { description: handle })).toMatchObject({
      outcome: "resolved",
      decidedBy: "address",
      matches: [{ address: handle }],
    });
    expect(
      await h.call("resolve_target", { description: handle, kind: "component", module: h.path }),
    ).toMatchObject({ outcome: "resolved", decidedBy: "address" });
    const refusal = (reason: string) => ({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_NOT_FOUND",
          repair: { id: "reread-source-basis", params: { component: "resolve_target", reason } },
        },
      ],
    });
    expect(await h.call("resolve_target", { description: handle, kind: "jsx-site" })).toMatchObject(
      refusal("wrong-row-kind"),
    );
    expect(
      await h.call("resolve_target", { description: handle, module: "src/app.tsx" }),
    ).toMatchObject(refusal("wrong-row-kind"));
    const absent = handle.replace(/:([^:]+)$/u, ":$199");
    expect(await h.call("resolve_target", { description: absent })).toMatchObject(
      refusal("non-member-address"),
    );
    const foreign = handle.replace(/^b3:[0-9a-f]{32}/u, `b3:${"0".repeat(32)}`);
    expect(await h.call("resolve_target", { description: foreign })).toMatchObject(
      refusal("stale-address"),
    );
    // A handle joined with the tag a read prints after its short handle is that address; one
    // whose tag is not its own is no member.
    expect(
      await h.call("resolve_target", {
        description: `${handle}@${authoredSiteHandleTag(handle)}`,
      }),
    ).toMatchObject({ outcome: "resolved", decidedBy: "address", matches: [{ address: handle }] });
    expect(
      await h.call("resolve_target", {
        description: `${handle}@${authoredSiteHandleTag(foreign)}`,
      }),
    ).toMatchObject(refusal("non-member-address"));

    // An unknown module refuses missing-target; a real one without sites of the kind has none.
    expect(
      await h.call("resolve_target", {
        description: "anything",
        module: "karst-programs/composition/Absent.tsx",
      }),
    ).toMatchObject(refusal("missing-target"));
    expect(
      await h.call("resolve_target", {
        description: "anything",
        kind: "declaration",
        module: "src/app.tsx",
      }),
    ).toMatchObject({ outcome: "none-fits", decidedBy: "no-candidates", matches: [] });
    expect(classifier.requests).toHaveLength(0);
  });

  it("refuses a failed classifier call and a dirty draft with coded diagnostics", async () => {
    const rejected = scriptedClassifier(() => new Response("{}", { status: 401 }));
    const h = await programTarget(createResolveTargetPortV1({ client: rejected.client }));
    expect(
      await h.call("resolve_target", { description: "the archive button", module: h.path }),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_CLASSIFIER_UNAVAILABLE",
          fault: "user",
          repair: { id: "configure-classifier", params: { reason: "rejected-key" } },
        },
      ],
    });
    expect(await h.service.history("composition")).toHaveLength(1);

    // The tool call's cancellation reaches the classifier client, which then sends nothing.
    const stopped = new AbortController();
    stopped.abort();
    expect(
      unwrap(
        await h.surface.call(
          "resolve_target",
          { description: "the archive button", module: h.path },
          context(),
          stopped.signal,
        ),
      ),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_CLASSIFIER_UNAVAILABLE", repair: { params: { reason: "aborted" } } },
      ],
    });

    const drafted = await h.coordinator.mutate({
      invocationId: `ati1_b3:${"e".repeat(32)}`,
      attachmentKey: KEY,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "replace",
            path: h.path,
            replacements: [{ oldText: 'title="old"', newText: "title={}" }],
          },
        ],
      },
    });
    expect(drafted.status).toBe("drafted");
    expect(await h.call("resolve_target", { description: "the archive button" })).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_WORKING_DRAFT_PENDING",
          repair: {
            id: "settle-working-draft",
            params: { tool: "resolve_target", pendingCount: 1 },
          },
        },
      ],
    });
    expect(rejected.requests).toHaveLength(1);
  });
});

describe("resolve_target within the classifier's limits", () => {
  const WIDE = [
    "export const LIMIT = 3;",
    "export function Card() {",
    '  return <section><h2 title="old">Hello</h2><button>Archive</button></section>;',
    "}",
    "export function Footer() {",
    "  return <footer><small>Terms</small></footer>;",
    "}",
    "export const banner = <aside>Notice</aside>;",
    "",
  ].join("\n");
  /** One saved program; each case binds its own scripted client. */
  async function wide() {
    let port: SourceTargetResolveTargetPortV1 | undefined;
    const h = await programTarget((input) => port!(input), WIDE);
    return {
      ...h,
      scripted(script: Probabilities, limits: Partial<ClassifierConfiguration>) {
        const classifier = scriptedClassifier(script, limits);
        port = createResolveTargetPortV1({ client: classifier.client });
        return classifier;
      },
    };
  }
  const refusal = (limit: number, actual: number) => ({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_RESOLVE_TARGET_TOO_MANY_OPTIONS",
        fault: "user",
        repair: { id: "narrow-resolve-target", params: { limit, actual } },
      },
    ],
  });
  const questions = (classifier: ReturnType<typeof scriptedClassifier>) =>
    classifier.requests.map((request) => Object.keys(request.questions)[0]);

  it("offers more than 255 elements as a shortlist and refuses only when a component's elements exceed one Choice", async () => {
    const rows = Array.from({ length: 300 }, (_, index) => `    <li>Row ${index}</li>`);
    const source = [
      "export function List() {",
      "  return <ul>",
      ...rows,
      "    <li><button>Archive</button></li>",
      "  </ul>;",
      "}",
      "",
    ].join("\n");
    let answer: Probabilities = (criteria) => ({ [keyOf(criteria, "<button>")]: 0.9, none: 0.02 });
    const classifier = scriptedClassifier((criteria, question) => answer(criteria, question));
    const h = await programTarget(createResolveTargetPortV1({ client: classifier.client }), source);
    const args = { description: "the archive button", kind: "jsx-site" };
    const resolved = await h.call("resolve_target", args);
    expect(resolved, JSON.stringify(resolved).slice(0, 2000)).toMatchObject({
      outcome: "resolved",
      decidedBy: "classifier",
      offered: 254,
      noneFits: 0.02,
      matches: [{ kind: "jsx-site", label: "<button>", probability: 0.9 }],
    });
    expect(questions(classifier)).toEqual(["target"]);
    const criteria = classifier.requests[0]!.questions.target!.criteria;
    expect(Object.keys(criteria)).toHaveLength(255);
    // The 303 candidates are ordered by the description's words: the button and the row holding it lead.
    expect(["c1", "c2"]).toContain(keyOf(criteria, "<button>"));

    // "None of these" continues to the component; its 303 elements are more than one Choice offers.
    answer = (_criteria, question): Record<string, number> =>
      question === "target" ? { none: 0.9 } : { g1: 0.9 };
    expect(await h.call("resolve_target", args)).toMatchObject(refusal(254, 303));
    expect(questions(classifier)).toEqual(["target", "target", "target-component"]);
  });

  it("continues from none of these to the component and then its elements", async () => {
    const h = await wide();
    const outside = (criteria: Readonly<Record<string, string | null>>) =>
      Object.keys(criteria).find((key) =>
        criteria[key]!.startsWith("JSX elements written outside any component"),
      )!;
    // No word of the description is in the source, so the shortlist is the first elements in source order.
    const args = { description: "the dismissible banner", kind: "jsx-site", module: h.path };

    // Six elements, five options beside "none": the module-level element is not in the shortlist.
    let classifier = h.scripted(
      (criteria, question): Record<string, number> =>
        question === "target"
          ? { none: 0.9 }
          : question === "target-component"
            ? { [outside(criteria)]: 0.8, none: 0.1 }
            : { [keyOf(criteria, "<aside>")]: 0.85, none: 0.05 },
      { maxChoiceOptions: 6 },
    );
    const resolved = await h.call("resolve_target", args);
    expect(resolved, JSON.stringify(resolved)).toMatchObject({
      outcome: "resolved",
      decidedBy: "classifier",
      noneFits: 0.05,
      offered: 6,
      matches: [
        { kind: "jsx-site", label: "<aside>", probability: 0.85, module: { path: h.path } },
      ],
    });
    expect(resolved.matches[0]).not.toHaveProperty("component");
    expect(questions(classifier)).toEqual(["target", "target-component", "target-element"]);
    expect(Object.keys(classifier.requests[0]!.questions.target!.criteria)).toEqual([
      "c1",
      "c2",
      "c3",
      "c4",
      "c5",
      "none",
    ]);
    expect(
      Object.values(classifier.requests[0]!.questions.target!.criteria).some((criterion) =>
        criterion!.includes("<aside>"),
      ),
    ).toBe(false);
    expect(classifier.requests[1]!.questions["target-component"]!.criteria).toEqual({
      g1: `JSX elements written in component Card in ${h.path}:\n<section>, <h2> "Hello", <button> "Archive"`,
      g2: `JSX elements written in component Footer in ${h.path}:\n<footer>, <small> "Terms"`,
      g3: 'JSX elements written outside any component:\n<aside> "Notice"',
      none: "No listed option holds the element the description refers to.",
    });
    expect(Object.keys(classifier.requests[2]!.questions["target-element"]!.criteria)).toEqual([
      "c1",
      "none",
    ]);

    // "None" at the component level is none of all candidates.
    classifier = h.scripted(
      (_criteria, question): Record<string, number> =>
        question === "target" ? { none: 0.9 } : { none: 0.7, g1: 0.2 },
      { maxChoiceOptions: 6 },
    );
    expect(await h.call("resolve_target", args)).toMatchObject({
      outcome: "none-fits",
      decidedBy: "classifier",
      matches: [],
      noneFits: 0.7,
      offered: 6,
    });
    expect(questions(classifier)).toEqual(["target", "target-component"]);
    // So is "none" among the elements of a component picked clear of the others, though under 0.5.
    classifier = h.scripted(
      (_criteria, question): Record<string, number> =>
        question === "target"
          ? { none: 0.9 }
          : question === "target-component"
            ? { g2: 0.45, g1: 0.2 }
            : { none: 0.6 },
      { maxChoiceOptions: 6 },
    );
    expect(await h.call("resolve_target", args)).toMatchObject({
      outcome: "none-fits",
      decidedBy: "classifier",
      matches: [],
      noneFits: 0.6,
      offered: 6,
    });
    expect(Object.keys(classifier.requests[2]!.questions["target-element"]!.criteria)).toEqual([
      "c1",
      "c2",
      "none",
    ]);

    // Tied components: the elements of every tied one are offered together.
    classifier = h.scripted(
      (criteria, question): Record<string, number> =>
        question === "target"
          ? { none: 0.9 }
          : question === "target-component"
            ? { g1: 0.4, g2: 0.3, none: 0.1 }
            : { [keyOf(criteria, "<small>")]: 0.4, [keyOf(criteria, "<h2>")]: 0.3 },
      { maxChoiceOptions: 6 },
    );
    expect(await h.call("resolve_target", args)).toMatchObject({
      outcome: "ambiguous",
      decidedBy: "classifier",
      offered: 6,
      matches: [
        { label: "<small>", probability: 0.4 },
        { label: "<h2>", probability: 0.3 },
      ],
    });
    expect(Object.keys(classifier.requests[2]!.questions["target-element"]!.criteria)).toEqual([
      "c1",
      "c2",
      "c3",
      "c4",
      "c5",
      "none",
    ]);
    // Three tied components hold six elements, one more than fits: no tied component is dropped.
    classifier = h.scripted(
      (_criteria, question): Record<string, number> =>
        question === "target" ? { none: 0.9 } : { g1: 0.4, g2: 0.3, g3: 0.25, none: 0.05 },
      { maxChoiceOptions: 6 },
    );
    expect(await h.call("resolve_target", args)).toMatchObject(refusal(5, 6));
    expect(questions(classifier)).toEqual(["target", "target-component"]);

    // The shortlist left an element out, so an answer with no likely site continues whatever "none"
    // scored. "None" tied with a component leaves that component's elements to ask about.
    classifier = h.scripted(
      (criteria, question): Record<string, number> =>
        question === "target"
          ? { none: 0.45, [keyOf(criteria, "<h2>")]: 0.3 }
          : question === "target-component"
            ? { none: 0.4, [outside(criteria)]: 0.35 }
            : { [keyOf(criteria, "<aside>")]: 0.85 },
      { maxChoiceOptions: 6 },
    );
    expect(await h.call("resolve_target", args)).toMatchObject({
      outcome: "resolved",
      decidedBy: "classifier",
      offered: 6,
      matches: [{ label: "<aside>" }],
    });
    expect(questions(classifier)).toEqual(["target", "target-component", "target-element"]);
    expect(Object.keys(classifier.requests[2]!.questions["target-element"]!.criteria)).toEqual([
      "c1",
      "none",
    ]);
    // A likely site in the shortlist still decides in one question.
    classifier = h.scripted((criteria) => ({ [keyOf(criteria, "<h2>")]: 0.6, none: 0.3 }), {
      maxChoiceOptions: 6,
    });
    expect(await h.call("resolve_target", args)).toMatchObject({
      outcome: "resolved",
      noneFits: 0.3,
      offered: 5,
      matches: [{ label: "<h2>" }],
    });
    expect(questions(classifier)).toEqual(["target"]);

    // Three groups do not fit a Choice of three options: the second level cannot be offered.
    classifier = h.scripted((_criteria) => ({ none: 0.9 }), { maxChoiceOptions: 3 });
    expect(await h.call("resolve_target", args)).toMatchObject(refusal(2, 3));
    expect(questions(classifier)).toEqual(["target"]);
  });

  it("never shortlists components or an unkinded request: one Choice over all of them, or KST_RESOLVE_TARGET_TOO_MANY_OPTIONS", async () => {
    const h = await wide();
    // Two components and "none" fit three options, as before the limits changed.
    let classifier = h.scripted((criteria) => ({ [keyOf(criteria, "Footer")]: 0.8, none: 0.1 }), {
      maxChoiceOptions: 3,
    });
    expect(
      await h.call("resolve_target", {
        description: "where the terms go",
        kind: "component",
        module: h.path,
      }),
    ).toMatchObject({
      outcome: "resolved",
      decidedBy: "classifier",
      noneFits: 0.1,
      offered: 2,
      matches: [{ kind: "component", label: "Footer" }],
    });
    expect(Object.keys(classifier.requests[0]!.questions.target!.criteria)).toEqual([
      "c1",
      "c2",
      "none",
    ]);
    expect(classifier.requests[0]!.questions.target!.instructions).not.toContain("innermost");
    classifier = h.scripted((_criteria) => ({ none: 0.9 }), { maxChoiceOptions: 3 });
    expect(
      await h.call("resolve_target", {
        description: "the pricing table",
        kind: "component",
        module: h.path,
      }),
    ).toMatchObject({
      outcome: "none-fits",
      decidedBy: "classifier",
      matches: [],
      noneFits: 0.9,
      offered: 2,
    });
    expect(questions(classifier)).toEqual(["target"]);

    // A declaration request is one Choice over every declaration, and "none" is none of them.
    classifier = h.scripted((criteria) => ({ [keyOf(criteria, "LIMIT")]: 0.8, none: 0.1 }), {});
    const declaration = {
      description: "how many rows a page shows",
      kind: "declaration",
      module: h.path,
    };
    expect(await h.call("resolve_target", declaration)).toMatchObject({
      outcome: "resolved",
      decidedBy: "classifier",
      noneFits: 0.1,
      offered: 2,
      matches: [
        { kind: "declaration", label: "LIMIT", probability: 0.8, module: { path: h.path } },
      ],
    });
    expect(Object.keys(classifier.requests[0]!.questions.target!.criteria)).toEqual([
      "c1",
      "c2",
      "none",
    ]);
    classifier = h.scripted((_criteria) => ({ none: 0.9 }), {});
    expect(await h.call("resolve_target", declaration)).toMatchObject({
      outcome: "none-fits",
      decidedBy: "classifier",
      matches: [],
      noneFits: 0.9,
      offered: 2,
    });
    expect(questions(classifier)).toEqual(["target"]);

    // More components than fit refuse, so "none" never stands for a shortlist's "none of these"
    // and placement, which reads none-fits as "create", receives the refusal instead.
    const unasked: Probabilities = (_criteria) => {
      throw new Error("The classifier must not be asked");
    };
    classifier = h.scripted(unasked, { maxChoiceOptions: 2 });
    expect(
      await h.call("resolve_target", {
        description: "the pricing table",
        kind: "component",
        module: h.path,
      }),
    ).toMatchObject(refusal(1, 2));
    expect(classifier.requests).toHaveLength(0);
    // The token limit refuses like the option limit.
    classifier = h.scripted(unasked, { maxStateAndQuestionTokens: 150 });
    expect(
      await h.call("resolve_target", {
        description: "the pricing table",
        kind: "component",
        module: h.path,
      }),
    ).toMatchObject(refusal(0, 2));
    expect(classifier.requests).toHaveLength(0);
    // An unkinded request holds every kind: two components, two declarations and six elements.
    classifier = h.scripted(unasked, { maxChoiceOptions: 10 });
    expect(
      await h.call("resolve_target", { description: "the pricing table", module: h.path }),
    ).toMatchObject(refusal(9, 10));
    expect(classifier.requests).toHaveLength(0);
  });

  it("offers only the components a caller's filter lists, and says beforehand when the full list would refuse KST_RESOLVE_TARGET_TOO_MANY_OPTIONS", async () => {
    const h = await wide();
    const observation = await h.sourceTargetHost.observe(h.target, KEY, "draft");
    const limits = { ...CLASSIFIER_CONFIGURATION, maxChoiceOptions: 2 };
    const component = { description: "where the terms go", kind: "component" as const };
    const footer = [{ kind: "component" as const, path: h.path, name: "Footer" }];
    // Two components and "none" exceed two options; the filter's one component fits.
    expect(resolveTargetOverflowsV1({ observation, request: component, limits })).toBe(true);
    expect(
      resolveTargetOverflowsV1({ observation, request: component, limits, components: footer }),
    ).toBe(false);
    expect(
      resolveTargetOverflowsV1({
        observation,
        request: component,
        limits: CLASSIFIER_CONFIGURATION,
      }),
    ).toBe(false);
    // Elements are shortlisted, and a request decided without the classifier is never refused.
    expect(
      resolveTargetOverflowsV1({
        observation,
        request: { description: "the terms", kind: "jsx-site" },
        limits,
      }),
    ).toBe(false);
    expect(
      resolveTargetOverflowsV1({
        observation,
        request: { description: "Card", kind: "component" },
        limits,
      }),
    ).toBe(false);

    const classifier = scriptedClassifier(
      (criteria) => ({ [keyOf(criteria, "Footer")]: 0.8, none: 0.1 }),
      { maxChoiceOptions: 2 },
    );
    const port = createResolveTargetPortV1({ client: classifier.client });
    expect(await port({ observation, request: component, components: footer })).toMatchObject({
      outcome: "resolved",
      decidedBy: "classifier",
      offered: 1,
      matches: [{ kind: "component", label: "Footer" }],
    });
    expect(Object.keys(classifier.requests[0]!.questions.target!.criteria)).toEqual(["c1", "none"]);
    // An address handle is read against the filtered list too.
    const card = (await port({ observation, request: { description: "Card", kind: "component" } }))
      .matches[0]!.address;
    await expect(
      port({
        observation,
        request: { description: formatAuthoredSiteHandle(card as never), kind: "component" },
        components: footer,
      }),
    ).rejects.toMatchObject({
      code: "KST_SOURCE_TARGET_NOT_FOUND",
      repair: { params: { reason: "non-member-address" } },
    });
    // The filter leaves other kinds alone.
    const decl = await port({
      observation,
      request: { description: "LIMIT", kind: "declaration" },
      components: footer,
    });
    expect(decl).toMatchObject({
      outcome: "resolved",
      decidedBy: "name",
      matches: [{ label: "LIMIT" }],
    });
  });
});

describe("resolve_target enablement", () => {
  it("is enabled only when helpers are on and Pi has a credential for the provider", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-classifier-helpers-"));
    try {
      const stores = classifierStoresIn(root);
      const serving = createServingClassifierV1({ stores: () => stores });
      expect(await serving.helpersEnabled()).toBe(false);
      await stores.settings.replace({ ...DEFAULT_CLASSIFIER_SETTINGS, helpers: true });
      expect(await serving.helpersEnabled()).toBe(false);
      await savePiApiKey(root, "classifier-key");
      expect(await serving.helpersEnabled()).toBe(true);
      await stores.settings.replace({ ...DEFAULT_CLASSIFIER_SETTINGS, helpers: false });
      expect(await serving.helpersEnabled()).toBe(false);
      await writeFile(join(root, "state", "classifier.json"), "not json");
      expect(await serving.helpersEnabled()).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("logs each classifier exchange to the stores' wire log without the key", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-classifier-wire-"));
    try {
      const settingsLocation = { path: join(root, "state", "classifier.json") };
      const wireLog = classifierWireLogLocation(settingsLocation);
      const stores: ClassifierStores = classifierStoresIn(root);
      expect(stores.wireLog).toEqual(wireLog);
      const secret = "classifier-secret-key-0123456789";
      await savePiApiKey(root, secret);
      const classifier = scriptedClassifier((criteria) => ({
        [keyOf(criteria, "<button>")]: 0.9,
        none: 0.05,
      }));
      const serving = createServingClassifierV1({
        stores: () => stores,
        client: { fetch: classifier.fetch, egressAvailable: true },
      });
      const h = await programTarget(resolveTargetOverServingV1(serving));
      expect(
        await h.call("resolve_target", { description: "the archive button", module: h.path }),
      ).toMatchObject({
        outcome: "resolved",
        decidedBy: "classifier",
        matches: [{ label: "<button>" }],
      });
      const logged = await readFile(wireLog.path, "utf8");
      const records = logged
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { purpose: string; status: number });
      expect(records).toEqual([
        expect.objectContaining({ purpose: "resolve_target", status: 200 }),
      ]);
      expect(logged).not.toContain(secret);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("logs a controller turn's call and a resolve_target call through one queue: the log rotates once and keeps both records", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-classifier-wire-order-"));
    try {
      const stores = classifierStoresIn(root);
      await savePiApiKey(root, "classifier-key");
      const wireLog = stores.wireLog!;
      // One record short of the cap: the next append rotates, the one after it does not.
      const filler = `${"x".repeat(CLASSIFIER_WIRE_LOG_MAX_BYTES - 200)}\n`;
      await mkdir(dirname(wireLog.path), { recursive: true });
      await writeFile(wireLog.path, filler);
      const classifier = scriptedClassifier((criteria): Record<string, number> =>
        "a" in criteria ? { a: 0.9 } : { [keyOf(criteria, "<button>")]: 0.9, none: 0.05 },
      );
      const serving = createServingClassifierV1({
        stores: () => stores,
        client: { fetch: classifier.fetch, egressAvailable: true },
      });
      // Authoring's resolve_target asks through serving's request; the controller asks serving's
      // client directly. Two isolates' queues would each see the full file and each rotate.
      const h = await programTarget(resolveTargetOverServingV1(serving));
      const [resolved, turn] = await Promise.all([
        h.call("resolve_target", { description: "the archive button", module: h.path }),
        serving.client().ask({
          purpose: "controller-turn",
          state: "s",
          questions: { q: { type: "choice", instructions: "pick", criteria: { a: "A", b: "B" } } },
        }),
      ]);
      expect(resolved).toMatchObject({ outcome: "resolved" });
      expect(turn.ok).toBe(true);
      // The filler rotated whole, once; both calls are in the new file. Which call logs first is
      // not fixed, so the purposes are compared as a set.
      expect(
        await readFile(join(dirname(wireLog.path), CLASSIFIER_WIRE_LOG_ROTATED_FILE), "utf8"),
      ).toBe(filler);
      const purposes = (await readFile(wireLog.path, "utf8"))
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { purpose: string }).purpose);
      expect([...purposes].sort()).toEqual(["controller-turn", "resolve_target"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("adds the tool and its guidance only to a helper grant and surface", () => {
    const servingProjection = projectionFor(undefined);
    const material = createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
      }),
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection,
    });
    const fail = async (): Promise<never> => {
      throw new Error("composition-only host");
    };
    const host = {
      sourceTargetHost: { observe: fail, mutate: fail, recover: fail },
      acceptedSource: fail,
    } as unknown as ProtocolHost;
    const names = (tools: readonly { name: string }[]) => tools.map((tool) => tool.name);
    expect(names(material.manifest.tools)).not.toContain("resolve_target");
    expect(names(material.helpers!().manifest.tools)).toContain("resolve_target");
    expect(material.helpers!().composedPrompt.manifestDigest).not.toBe(
      material.composedPrompt.manifestDigest,
    );
    const plain = bindProjectAgentComposition(material, host);
    expect(plain.surface.has("resolve_target")).toBe(false);
    const port: SourceTargetResolveTargetPortV1 = fail;
    const helper = bindProjectAgentComposition(material, host, { resolveTarget: port });
    expect(helper.surface.has("resolve_target")).toBe(true);
    expect(helper.surface.specs).toBe(material.helpers!().manifest.tools);
    const snapshot = {
      revision: 3 as const,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"1".repeat(32)}` as const,
        acceptedRecordId: `aprr3_b3:${"2".repeat(32)}` as const,
      },
      head: {
        sessionId: "s",
        walEpoch: "e",
        seq: 0,
        projectId: `npr2_b3:${"3".repeat(32)}` as const,
      },
      derivationContextId: `dc1_b3:${"4".repeat(32)}` as const,
    };
    expect(
      compileAgentPrompt(material.composedPrompt, { snapshot, deployment: servingProjection })
        .prompt,
    ).not.toContain("resolve_target");
    expect(
      compileAgentPrompt(material.helpers!().composedPrompt, {
        snapshot,
        deployment: servingProjection,
      }).prompt,
    ).toContain(coreRulesOf("resolve_target"));

    const program = { boundProgram: "orders", policy: conversationPolicyV1("program") };
    const programGrant = (helpers: boolean) => {
      const grant = compileConversationGrant(helpers ? helper : plain, program);
      return {
        manifest: grant.manifest,
        prompt: compileAgentPrompt(grant.composedPrompt, {
          snapshot,
          deployment: servingProjection,
        }).prompt,
      };
    };
    expect(names(programGrant(false).manifest.tools)).not.toContain("resolve_target");
    expect(programGrant(false).prompt).not.toContain("resolve_target");
    expect(names(programGrant(true).manifest.tools)).toContain("resolve_target");
    expect(programGrant(true).prompt).toContain(coreRulesOf("resolve_target"));
  });
});

async function projectControl(path: string, request: ProjectControlRequest) {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    socket.once("connect", () => socket.end(encodeProjectControlRequest(request)));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  return decodeProjectControlReply(bytes);
}

function handshakeReply(socket: Duplex) {
  return new Promise<ReturnType<typeof decodeProjectAgentHandshakeReply>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const onData = (chunk: Buffer): void => {
      chunks.push(chunk);
      const combined = Buffer.concat(chunks);
      const newline = combined.indexOf(0x0a);
      if (newline < 0) return;
      socket.off("data", onData);
      try {
        resolve(decodeProjectAgentHandshakeReply(combined.subarray(0, newline + 1)));
      } catch (error) {
        reject(error);
      }
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });
}

/** One MCP session over the agent socket: list tools, call one. */
async function openMcp(path: string, credential: string) {
  const socket = createConnection(path);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  socket.write(encodeProjectAgentHandshake(credential));
  const reply = await handshakeReply(socket);
  if (!reply.ok) throw new Error(JSON.stringify(reply));
  const decoder = new ProjectMcpFrameDecoder();
  const frames: ProjectMcpSocketEnvelopeV1[] = [];
  const waiters: Array<(frame: ProjectMcpSocketEnvelopeV1) => void> = [];
  socket.on("data", (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) {
      const waiter = waiters.shift();
      if (waiter === undefined) frames.push(frame);
      else waiter(frame);
    }
  });
  const receive = () =>
    frames.length > 0
      ? Promise.resolve(frames.shift()!)
      : new Promise<ProjectMcpSocketEnvelopeV1>((resolve) => {
          waiters.push(resolve);
        });
  let id = 0;
  const request = async (method: string, params: Record<string, unknown>) => {
    const pending = receive();
    socket.write(
      encodeProjectMcpSocketFrame({
        revision: 1,
        kind: "jsonrpc",
        message: { jsonrpc: "2.0", id: ++id, method, params } as JSONRPCMessage,
      }),
    );
    return (await pending).message as { result?: Record<string, unknown> };
  };
  await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test", version: "0" },
  });
  socket.write(
    encodeProjectMcpSocketFrame({
      revision: 1,
      kind: "jsonrpc",
      message: { jsonrpc: "2.0", method: "notifications/initialized" } as JSONRPCMessage,
    }),
  );
  return {
    socket,
    async tools() {
      return ((await request("tools/list", {})).result!.tools as { name: string }[]).map(
        (tool) => tool.name,
      );
    },
    async call(name: string, args: Record<string, unknown>) {
      const result = (
        await request("tools/call", {
          name,
          arguments: args,
          _meta: {
            "io.karst/invocation": {
              revision: 1,
              id: `ati1_b3:${String(id + 1).padStart(32, "0")}`,
            },
            "io.karst/attachment": { revision: 1, client: "pi", key: "helper-conversation" },
          },
        })
      ).result!;
      return JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, unknown>;
    },
  };
}

describe("on one history-sourced runtime", () => {
  let fixture: Awaited<ReturnType<typeof historySourcedFixture>>;
  let stores: ClassifierStores;
  let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>>;
  beforeAll(async () => {
    fixture = await historySourcedFixture({ opening: true });
    stores = classifierStoresIn(join(fixture.root, "classifier"));
    started = await startHistorySourcedRuntime(fixture, [], undefined, undefined, undefined, {
      helmLaunch: { classifierStores: () => stores },
    });
  }, 120_000);
  afterAll(async () => {
    await started?.service.close();
    if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  });

  it("offers resolve_target to a development attachment only when helpers are on and a key is saved", async () => {
    await waitForServed(started.runtime, 0);
    const attach = async () => {
      const attached = await projectControl(started.service.controlSocketPath, {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "attach-agent",
      });
      if (!attached.ok || attached.result.kind !== "attachment")
        throw new Error(JSON.stringify(attached));
      return attached.result.attachment;
    };
    const detach = async (grant: { attachmentId: string; credential: string }) => {
      expect(
        (
          await projectControl(started.service.controlSocketPath, {
            protocol: PROJECT_CONTROL_PROTOCOL,
            revision: PROJECT_CONTROL_REVISION,
            method: "detach-agent",
            attachmentId: grant.attachmentId,
            credential: grant.credential,
          })
        ).ok,
      ).toBe(true);
    };
    const granted = (grant: { manifest: { tools: readonly { name: string }[] } }) =>
      grant.manifest.tools.map((tool) => tool.name);
    const off = await attach();
    expect(granted(off)).not.toContain("resolve_target");
    const plain = await openMcp(started.service.agentSocketPath, off.credential);
    expect(await plain.tools()).not.toContain("resolve_target");
    plain.socket.destroy();
    await detach(off);

    // Helpers on without a key is `createClassifierHelpersV1`'s case above.
    await stores.settings.replace({ ...DEFAULT_CLASSIFIER_SETTINGS, helpers: true });

    await savePiApiKey(join(fixture.root, "classifier"), "classifier-key");
    const on = await attach();
    expect(granted(on)).toContain("resolve_target");
    expect(on.prompt).toContain(coreRulesOf("resolve_target"));
    const mcp = await openMcp(started.service.agentSocketPath, on.credential);
    try {
      expect(await mcp.tools()).toContain("resolve_target");
      // A unique exact name decides without the classifier, through the runtime's own dispatch.
      expect(
        await mcp.call("resolve_target", { description: "App", kind: "component" }),
      ).toMatchObject({
        outcome: "resolved",
        decidedBy: "name",
        matches: [{ kind: "component", label: "App" }],
      });
    } finally {
      mcp.socket.destroy();
    }
  }, 120_000);

  // After the attachment case: this one saves a revision the runtime never serves (its deliver is a no-op).
  it("resolves and answers none-fits on an application target", async () => {
    await waitForServed(started.runtime, 0);
    const session = started.runtime.session;
    if (session.kind !== "ready") throw new Error("Expected actual project authoring owner");
    await session.useAuthoring(async (final) => {
      const target = { kind: "project" as const };
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: session.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver: async () => {},
      });
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target,
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
      const path = "src/Card.tsx";
      const saved = await host.mutate(target, {
        context: context(),
        adapter: SOURCE_EDIT_ADAPTER_V2,
        basis: { kind: "project", snapshot: session.acceptedSnapshot() } as SourceTargetBasisV1,
        request: { files: [{ kind: "write", path, source: SOURCE }] },
      });
      expect(saved.status, JSON.stringify(saved)).toBe("saved");
      let answer: Probabilities = (criteria) => ({
        [keyOf(criteria, "<button>")]: 0.9,
        none: 0.05,
      });
      const classifier = scriptedClassifier((criteria, question) => answer(criteria, question));
      const surface = createSourceTargetToolSurfaceV1({
        host,
        resolveTarget: createResolveTargetPortV1({ client: classifier.client }),
      });
      const call = async (name: string, args: Record<string, unknown>) =>
        unwrap(await surface.call(name, args, context()));
      const resolved = await call("resolve_target", {
        description: "the archive button",
        kind: "jsx-site",
        module: path,
      });
      expect(resolved, JSON.stringify(resolved)).toMatchObject({
        outcome: "resolved",
        decidedBy: "classifier",
        target,
        matches: [{ label: "<button>", probability: 0.9, module: { path } }],
      });
      answer = () => ({ none: 0.9 });
      expect(
        await call("resolve_target", { description: "the login form", module: path }),
      ).toMatchObject({
        outcome: "none-fits",
        decidedBy: "classifier",
        matches: [],
        noneFits: 0.9,
      });
    });
  }, 120_000);
});
