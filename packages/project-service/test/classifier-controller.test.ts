/**
 * The classifier controller core: pools, round 1, placement, the tie rule, result routing and
 * outcomes, with scripted classifier answers through the real client and an injected fetch.
 *
 * Real: the shipped library tables, schema specialization, expression enumeration, the NF executor, program
 * assembly, the memory store, the standard source coordinator, the program adapter and the tool
 * host. Injected: accepted history and dependency ports, as in `program-template-tools`.
 */
import { permissiveCreateCheckForTest } from "./permissive-ids.js";
import { channel } from "node:diagnostics_channel";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import type { HelmMessage } from "@karst/chat/state";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  ownCatalogInstanceUpdateQueryV1,
  type SourceTargetBasisV1,
  type SourceTargetResultV1,
  type SourceTargetTemplateFillRequestV1,
} from "@karst/authoring-surface/source-target-contract";
import { ownApplicationWriteRequestV1 } from "@karst/authoring-surface/application-projection-contract";
import {
  createSourceTargetToolSurfaceV1,
  type SourceTargetToolHostV1,
  type SourceTargetToolObservationV1,
} from "@karst/authoring-surface/source-target-tools";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import { isCanonicalProjectModulePath } from "@karst/nf-core";
import {
  FIXTURE_CATALOG_RECORDS,
  readFixtureCatalogRecords,
  registeringFillRecords,
} from "./catalog-record-fixture.js";
import { authoredSiteRoster } from "@karst/atlas";
import { createSourceFactsV1, type SourceFactsV1 } from "@karst/authoring-surface/source-facts";
import { deriveAuthenticatedAuthoredSiteRows } from "../../authoring/src/authored-site-occurrences.js";

import { canonicalJson } from "../src/atomic-store.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import type { CollectionPlaceV1, CollectionV1 } from "../src/collection-places.js";
import type { LibraryTemplateRecordV1 } from "../src/library-templates.js";
import { programMaterialCodecV1, type ProgramHostAuthority } from "../src/program-assembly.js";
import { programMountContextMessage } from "../src/program-mount-context.js";
import { createProgramGeneration } from "../src/program-generation.js";
import { fakeProgramChild } from "./helpers/program-child.js";
import {
  createProjectTemplateFillerV1,
  type ProgramTemplateFillSetAppliedV1,
} from "../src/program-template-fill.js";
import { FsProgramGenerationStore } from "../src/program-generation-store.js";
import { createProgramIds } from "../src/program-ids.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import { createProgramService, type ProgramServicePorts } from "../src/program-service.js";
import { FsProgramStore, type ProjectInstanceId } from "../src/program-store.js";
import {
  createProgramSourceTargetAdapterV1,
  templateOutcome,
} from "../src/program-source-target.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { ownSourceTargetNfEditV1 } from "@karst/authoring-surface/source-target-contract";
import {
  createFsSourceTargetAuthoringBackingV1,
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../src/source-target-authoring.js";
import {
  createSourceTargetToolHostV1,
  type SourceTargetOwnerV1,
} from "../src/source-target-tool-host.js";
import { estimateClassifierTokens, CLASSIFIER_CONFIGURATION } from "@karst/classifier/client";
import { projectClassifierConversation } from "@karst/classifier/conversation";
import {
  checkClassifierFormValue,
  classifierOverAuthoringRequests,
  createClassifierController,
  type ClassifierAuthoringRequestV1,
  type ClassifierCatalogOpener,
  type ClassifierControllerOptions,
} from "@karst/classifier/controller";
import { createClassifierAuthoringRequests } from "../src/classifier-authoring-requests.js";
import { CLASSIFIER_CATALOG_MEMBERS_V1 } from "@karst/classifier/catalog-members";
import {
  classifierHost,
  crossedClassifierMembers,
  programClassifierCatalog,
  projectClassifierCatalog,
} from "./helpers/classifier-catalog.js";
import { buildClassifierSpanPool } from "@karst/classifier/spans";
import { buildClassifierConstructionPool } from "@karst/classifier/construction-pool";
import { createSpellChecker, type SpellingLexicon } from "@karst/classifier/spelling";
import {
  PROGRAM_GENERATION_CANNOT_ASK,
  PROGRAM_GENERATION_MAY_ASK,
  type ClassifierTurnInput,
  type ClassifierTurnOutcome,
  type ClassifierTurnStep,
} from "@karst/classifier/turn";
import { INSTALLED_MEASUREMENT_CHANNEL_NAME } from "../src/installed-measurement.js";
import {
  ownHelmClassifierTraceV1,
  type ClassifierAnswerV1,
  type ClassifierFormV1,
  type JsonValue,
} from "@karst/chat/protocol";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import {
  APP,
  CLASSIFIER_TEST_TEMPLATE_EXPORTS,
  CLIENT_PACKAGES,
  HOST,
  MAIN,
  MAIN_SOURCE,
  PROGRAM,
  SELECTOR,
  SESSION,
  UTF8,
  controllerFor,
  harness,
  instanceModule,
  recorded,
  scriptedClassifier,
  target,
  turn,
  type Harness,
  type Rule,
  type Script,
  type Sent,
  type Wrap,
} from "./helpers/classifier-program-harness.js";
import { templateProgramDependencies } from "./helpers/template-program-dependencies.js";

const MOUNT_CONTEXT = {
  modulePath: "app/main.tsx",
  moduleSource: "export function App() { return <main/>; }",
  propsExpression: "{ order, onDone }",
};
/** A construction's id by its label: ids follow catalog order, which grows with the library. */
function idOf(trace: Record<string, any>, label: string): string {
  const found = (
    trace.constructions as readonly { readonly id: string; readonly label: string }[]
  ).find((row) => row.label === label);
  if (found === undefined)
    throw new Error(`no construction ${label} in ${JSON.stringify(trace.constructions)}`);
  return found.id;
}

/** The questions of the round-1 request(s), id → instructions and criteria. */
const round1 = (classifier: ReturnType<typeof scriptedClassifier>) =>
  classifier.requests
    .filter((request) => request.questions !== undefined)
    .flatMap((request) => Object.entries(request.questions));

const ARCHIVE_SCRIPT: Script = {
  members: ["RecordList of projects"],
  rules: [
    {
      q: /RecordList of projects: The field shown as each record's title/u,
      pick: /the field title/u,
    },
    {
      q: /RecordList of projects: The field shown as each record's detail/u,
      pick: /the field status/u,
    },
    { q: /RecordList of projects: The field records are sorted by/u, pick: /the field priority/u },
    { q: /RecordList of projects: True sorts from the largest/u, pick: "true" },
    { q: /RecordList of projects: Show the records as a table or as cards/u, pick: '"table"' },
    {
      q: /RecordList of projects:.*Does the latest request ask for a condition on status/u,
      pick: true,
    },
    {
      q: /RecordList of projects:.*If the request constrains status, which condition/u,
      pick: /status equals "archived"/u,
    },
    {
      q: /RecordList of projects:.*Which item does the request ask for at rowActions\[0\], or end\?/u,
      pick: /^SetFieldAction/u,
    },
    {
      q: /RecordList of projects:.*Which item does the request ask for at rowActions\[1\], or end\?/u,
      pick: "end",
    },
    {
      q: /RecordList of projects with SetFieldAction as rowActions\[0\]: The field to set/u,
      pick: /the field status/u,
    },
    {
      q: /RecordList of projects with SetFieldAction as rowActions\[0\] and rowActions\[0\]\/field status: The value/u,
      pick: '"archived"',
    },
  ],
};

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** An adapter whose `prepare` refuses while `held`, so a valid edit stays pending in the draft. */
function holding(gate: { held: boolean }): Wrap {
  return (adapter) => ({
    ...adapter,
    async prepare(candidate, basis) {
      if (gate.held)
        return {
          kind: "refused",
          diagnostics: [
            {
              code: "KST_SOURCE_REQUEST_INVALID",
              fault: "user",
              message: "held by the test",
              repair: {
                id: "fix-source-request",
                params: { component: "test", reason: "request-shape" },
              },
            },
          ],
        };
      return adapter.prepare(candidate, basis);
    },
  });
}

const MESSAGE = "archived projects, highest priority first, with an archive button";

/**
 * A request token limit no request reaches. The whole speculative round 1 of `MESSAGE` grows with
 * every catalog slot it asks and can exceed the shipped 32,000 estimated tokens, so a case that shows
 * another limit deciding the split lifts this one instead of relying on that size.
 */
const UNBOUNDED_TOKENS = { maxRequestTokens: Number.MAX_SAFE_INTEGER } as const;

describe("Classifier controller round 1", () => {
  it("builds and saves a RecordList with a set-field action, asking only the chosen construction's slots", async () => {
    const h = await harness();
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT);
    const outcome = await controllerFor(h, classifier).run(turn(MESSAGE));
    expect(outcome).toMatchObject({
      next: { kind: "done" },
      summary:
        "Saved RecordList of projects (ProjectsRecordList) (review round 1: nothing missing)",
    });
    recorded(outcome);
    // Every construction's slots exceed one request's 32 questions, so round 1 splits: kind, leftover
    // and membership, then the chosen list's root slots and child positions, then the selected
    // child's slots; review finds nothing missing.
    expect(purposes(outcome)).toEqual([
      "classifier-round-1-membership",
      "classifier-round-1-slots",
      "classifier-round-1-items",
      "classifier-review-1",
    ]);
    const questions = round1(classifier).map(([, question]) => question.instructions);
    expect(questions).toContain("What is the latest message doing?");
    expect(
      questions.some((text) => text.startsWith("If the request asks for RecordList of tasks:")),
    ).toBe(false);
    expect(
      questions.some((text) =>
        /with SetFieldAction as rowActions\[0\] and rowActions\[0\]\/field status: The value/u.test(
          text,
        ),
      ),
    ).toBe(true);
    expect(await h.revisions()).toBe(2);
    expect(await h.headMain()).toContain("<ProjectsRecordList />");
    const list = await h.headAt(instanceModule("projects-record-list"));
    expect(list).not.toContain('status === "archived"');
    expect(list).toContain('status: { equals: "archived" }');
    expect(list).toContain("priority");
    expect(list).toContain("update(");
    const trace = outcome.trace as Record<string, any>;
    expect(trace.interpretations).toEqual(
      expect.arrayContaining([
        "  rowActions[0]: SetFieldAction",
        "  rowActions[0]/value: archived",
        "  sortField: priority",
        "  sortDescending: true",
      ]),
    );
    expect(trace.selected).toEqual([idOf(trace, "RecordList of projects")]);
    expect(trace.questionCount).toBe(
      classifier.requests.reduce((sum, request) => sum + Object.keys(request.questions).length, 0),
    );
    // Questions of the construction not chosen are recorded as unused.
    expect(
      trace.questions
        .filter(
          (row: { group: string; used: boolean }) =>
            row.group === idOf(trace, "RecordList of tasks"),
        )
        .every((row: { used: boolean }) => !row.used),
    ).toBe(true);
  }, 120_000);

  it("saves a two-root request as one revision", async () => {
    const h = await harness();
    const classifier = scriptedClassifier({
      members: ["RecordList of projects", "RecordList of tasks"],
    });
    const outcome = await controllerFor(h, classifier).run(
      turn("a projects table and a tasks table"),
    );
    expect(outcome.next).toEqual({ kind: "done" });
    expect(await h.revisions()).toBe(2);
    expect(await h.headMain()).toContain("<ProjectsRecordList />");
    expect(await h.headMain()).toContain("<TasksRecordList />");
  }, 120_000);

  /** Authoring's requests over `h`, each crossing a structured clone both ways, counted. */
  const countedRequests = (h: Awaited<ReturnType<typeof harness>>) => {
    const authoring = createClassifierAuthoringRequests({
      host: h.host,
      programs: () => h.service,
      projectTemplates: () => undefined,
    });
    const members: string[] = [];
    let sessions = 0;
    // Each member crosses as a structured clone both ways, as a message port carries it.
    const request = (async (member: string, ...args: unknown[]) => {
      members.push(member);
      const answer: unknown = await (authoring as (m: string, ...a: unknown[]) => Promise<unknown>)(
        member,
        ...structuredClone(args),
      );
      if (
        member === "openCatalog" &&
        typeof answer === "object" &&
        answer !== null &&
        "session" in answer
      )
        sessions += 1;
      if (member === "closeCatalog") sessions -= 1;
      return structuredClone(answer);
    }) as ClassifierAuthoringRequestV1;
    const over = classifierOverAuthoringRequests(request);
    /** Sessions still open once the close requests, which do not wait, have run. */
    const open = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return sessions;
    };
    return { over, members, open };
  };

  it("runs over authoring's one request port, data in and out, and closes its catalog session", async () => {
    const h = await harness();
    const classifier = scriptedClassifier({
      members: ["RecordList of projects", "RecordList of tasks"],
    });
    const { over, members, open } = countedRequests(h);
    const outcome = await controllerFor(h, classifier, {
      host: () => over.host,
      catalog: over.catalog,
    }).run(turn("a projects table and a tasks table"));
    expect(outcome.next).toEqual({ kind: "done" });
    expect(await h.headMain()).toContain("<TasksRecordList />");
    expect(new Set(members)).toEqual(
      new Set([
        "observe",
        "openCatalog",
        "catalog.list",
        "catalog.read",
        "catalog.ownedDeclarations",
        "mutate",
        "closeCatalog",
        ...members.filter((member) => member.startsWith("catalog.")),
      ]),
    );
    expect(members.filter((member) => member === "openCatalog")).toHaveLength(1);
    expect(await open()).toBe(0);
  }, 120_000);

  it("closes the catalog session of a turn that is cancelled after it opened one", async () => {
    const h = await harness();
    const abort = new AbortController();
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT);
    const { over, members, open } = countedRequests(h);
    await expect(
      controllerFor(h, classifier, {
        client: {
          configuration: classifier.client.configuration,
          ask: async (request: Parameters<typeof classifier.client.ask>[0]) => {
            const answered = await classifier.client.ask(request);
            abort.abort();
            return answered;
          },
        },
        host: () => over.host,
        catalog: over.catalog,
      }).run(turn(MESSAGE, { signal: abort.signal })),
    ).rejects.toThrow();
    expect(members.filter((member) => member === "openCatalog")).toHaveLength(1);
    expect(members).toContain("closeCatalog");
    expect(await open()).toBe(0);
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("picks a literal value from the span pool", async () => {
    const h = await harness();
    const classifier = scriptedClassifier({
      members: ["Banner"],
      rules: [{ q: /Banner: The banner text/u, pick: '"Welcome back"' }],
    });
    const outcome = await controllerFor(h, classifier).run(
      turn('add a banner that says "Welcome back"'),
    );
    expect(outcome.next).toEqual({ kind: "done" });
    expect(await h.headMain()).toContain("<Banner />");
    expect(await h.headAt(instanceModule("banner"))).toContain("Welcome back");
    const text = round1(classifier).find(([, question]) =>
      question.instructions.startsWith("If the request asks for Banner: The banner text"),
    )![1];
    expect(Object.values(text.criteria!)).toEqual(
      expect.arrayContaining(['"Welcome back"', '"banner"']),
    );
  }, 120_000);

  it("marks a request uncovered by a leftover answer", async () => {
    const h = await harness();
    const refused = await controllerFor(h, scriptedClassifier({ leftover: "burndown chart" })).run(
      turn("a burndown chart"),
    );
    recorded(refused);
    expect(refused.next).toEqual({
      kind: "refused",
      diagnostic: expect.objectContaining({
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: {
          id: "use-pi-for-uncovered",
          params: { reason: "leftover", part: "burndown chart" },
        },
      }),
    });
    // Partly covered under classifier-only in chat: refused naming the part, the user keeps or discards the covered part.
    const partial = await controllerFor(
      h,
      scriptedClassifier({ ...ARCHIVE_SCRIPT, leftover: "burndown chart" }),
    ).run(turn(`${MESSAGE} and a burndown chart`));
    expect(partial).toMatchObject({
      next: { kind: "pending" },
      summary: expect.stringContaining("burndown chart"),
      pending: {
        question: expect.stringContaining("burndown chart"),
        form: { kind: "pick", options: [{ key: "keep" }, { key: "discard" }] },
        state: { kind: "partial", fills: [{ template: { library: "RecordList" } }] },
      },
    });
    recorded(partial);
    // A run nobody can answer refuses it instead: no keep-or-discard question.
    const unanswered = await controllerFor(
      h,
      scriptedClassifier({ ...ARCHIVE_SCRIPT, leftover: "burndown chart" }),
    ).run(turn(`${MESSAGE} and a burndown chart`, { mode: "generation" }));
    expect(unanswered.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "leftover", part: "burndown chart" } },
      },
    });
    expect(unanswered.pending).toBeUndefined();
    expect(await h.revisions()).toBe(1);
    expect(await h.draftMain()).toBe(await h.headMain());
  }, 120_000);

  it('marks a request uncovered by "a part not listed here" when the part is outside the span cap', async () => {
    const h = await harness();
    const message =
      "projects table showing title status and priority columns sorted by priority as cards, and email it to finance nightly";
    const classifier = scriptedClassifier({
      members: ["RecordList of projects"],
      leftover: "unlisted",
    });
    const outcome = await controllerFor(h, classifier, { spans: { maxSpans: 3 } }).run(
      turn(message),
    );
    const leftover = round1(classifier).find(([, question]) =>
      question.instructions.includes("building_blocks can do"),
    )![1];
    expect(Object.values(leftover.criteria!).join(" ")).not.toContain("finance");
    expect(buildClassifierSpanPool(message, { maxSpans: 3 }).omitted).toBeGreaterThan(0);
    // The list is covered, so classifier-only chat refuses naming nothing and offers to keep the list.
    expect(outcome).toMatchObject({
      next: { kind: "pending" },
      pending: {
        form: { kind: "pick", options: [{ key: "keep" }, { key: "discard" }] },
        state: {
          kind: "partial",
          diagnostic: {
            code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
            repair: { params: { reason: "unlisted-part", part: null } },
          },
        },
      },
    });
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("refuses a wholly unsupported request", async () => {
    const h = await harness();
    // Membership answers are ignored: an unsupported request selects nothing, so nothing is offered to keep.
    const outcome = await controllerFor(
      h,
      scriptedClassifier({ ...ARCHIVE_SCRIPT, kind: "unsupported" }),
    ).run(turn("what time is it?"));
    expect(outcome.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "unsupported" } },
      },
    });
    expect((outcome.trace as Record<string, any>).selected).toEqual([]);
  }, 120_000);

  it("splits on the first dependency when the request is over the token limit", async () => {
    const h = await harness();
    // Tokens alone drive the split: the question limit is out of reach.
    const configuration = {
      ...CLASSIFIER_CONFIGURATION,
      maxQuestionsPerRequest: 1000,
      maxRequestTokens: 12_000,
    };
    const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT, configuration)).run(
      turn(MESSAGE),
    );
    expect(outcome.next).toEqual({ kind: "done" });
    const trace = outcome.trace as Record<string, any>;
    expect(trace.requests.map((row: { purpose: string }) => row.purpose)[0]).toBe(
      "classifier-round-1-membership",
    );
    expect(
      trace.requests.every(
        (row: { estimatedTokens: number }) => row.estimatedTokens <= configuration.maxRequestTokens,
      ),
    ).toBe(true);
    // The same turn sends round 1 whole when the request token limit allows it, and that whole
    // round is over the limit above, so tokens caused the split.
    const whole = await controllerFor(
      h,
      scriptedClassifier(ARCHIVE_SCRIPT, { ...configuration, ...UNBOUNDED_TOKENS }),
    ).run(turn(MESSAGE));
    expect(purposes(whole)[0]).toBe("classifier-round-1");
    expect(
      (whole.trace as Record<string, any>).requests[0].estimatedTokens as number,
    ).toBeGreaterThan(configuration.maxRequestTokens);
    // The second request asks only the chosen construction's slots.
    expect(
      trace.questions.filter(
        (row: { group: string; answer?: unknown }) =>
          row.group === idOf(trace, "RecordList of tasks") && row.answer !== undefined,
      ),
    ).toEqual([]);
  }, 120_000);

  it("gives the classifier the conversation projection: user messages and Pi's text, without tool calls", async () => {
    const h = await harness();
    const text = (key: string, value: string) => ({
      kind: "text" as const,
      key: `${key}:0` as const,
      text: value,
      final: true,
    });
    const messages: HelmMessage[] = [
      { role: "user", key: "m0", timestamp: 1, parts: [text("m0", "show my projects")] },
      {
        role: "assistant",
        key: "m1",
        timestamp: 2,
        provider: "p",
        model: "m",
        stopReason: "toolUse",
        parts: [
          { kind: "text", key: "m1:0", text: "Here is a list.", final: true },
          {
            kind: "tool",
            key: "m1:1",
            toolCallId: "c1",
            toolName: "read",
            status: "completed",
            argsText: "{}",
            result: { rows: ["secret row"] },
          },
        ],
      },
    ];
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT);
    await controllerFor(h, classifier).run(
      turn(MESSAGE, { conversation: projectClassifierConversation(messages) }),
    );
    expect(classifier.requests[0]!.state.conversation).toEqual([
      { role: "user", text: "show my projects" },
      { role: "assistant", text: "Here is a list." },
    ]);
    expect(JSON.stringify(classifier.requests[0]!.state)).not.toContain("secret row");
  }, 120_000);
});

describe("Classifier controller outcomes", () => {
  it("pending: a tie in chat asks the tied options", async () => {
    const h = await harness();
    // Four options: 0.4 / 0.35 / 0.15 / 0.1.
    const classifier = scriptedClassifier({
      ...ARCHIVE_SCRIPT,
      rules: [
        {
          q: /RecordList of projects: The field shown as each record's title/u,
          probabilities: [
            [/the field title/u, 0.4],
            [/the field status/u, 0.35],
            [/the field priority/u, 0.15],
            [/the field id/u, 0.1],
          ],
        },
        ...ARCHIVE_SCRIPT.rules!,
      ],
    });
    const outcome = await controllerFor(h, classifier).run(turn(MESSAGE));
    expect(outcome).toMatchObject({
      next: { kind: "pending" },
      pending: {
        form: { kind: "pick", options: [{ label: "title" }, { label: "status" }] },
        state: { kind: "tie", label: "titleField" },
      },
    });
    recorded(outcome);
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("pending: a missing set-field value asks for its candidates", async () => {
    const h = await harness();
    const rules = ARCHIVE_SCRIPT.rules!.filter((rule) => !String(rule.q).includes("The value"));
    const classifier = scriptedClassifier({
      ...ARCHIVE_SCRIPT,
      rules: [
        ...rules,
        {
          q: /rowActions\[0\] and rowActions\[0\]\/field status: The value the field is set to/u,
          pick: "missing",
        },
      ],
    });
    const outcome = await controllerFor(h, classifier).run(
      turn("archived projects with a status button"),
    );
    expect(outcome).toMatchObject({
      next: { kind: "pending" },
      pending: {
        form: { kind: "pick", options: [{ label: "active" }, { label: "archived" }] },
        state: { kind: "missing-slot", label: "rowActions[0]/value" },
      },
    });
  }, 120_000);

  it("pending: a covered result on a dirty draft is written to the draft with Accept / Keep editing", async () => {
    const gate = { held: false };
    const h = await harness({ wrap: holding(gate) });
    gate.held = true;
    expect(
      await h.call("source_edit", {
        files: [
          {
            kind: "replace",
            path: MAIN,
            replacements: [{ oldText: "Projects", newText: "Pending" }],
          },
        ],
      }),
    ).toMatchObject({ status: "drafted" });
    gate.held = false;
    const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(turn(MESSAGE));
    expect(outcome).toMatchObject({
      next: { kind: "pending" },
      pending: {
        form: { kind: "pick", options: [{ key: "accept" }, { key: "keep-editing" }] },
        state: { kind: "dirty-draft" },
      },
    });
    expect(await h.revisions()).toBe(1);
    const draft = (await h.draftMain())!;
    expect(draft).toContain("Pending");
    expect(draft).toContain("<ProjectsRecordList />");
  }, 120_000);

  it("pending: a save needing approval asks Approve / Reject and saves nothing", async () => {
    const h = await harness({
      wrap: (adapter) => ({
        ...adapter,
        confirmationForPlan: () => ({
          assessmentId: `aa2_b3:${"e".repeat(32)}`,
          reasons: ["the change deletes records"] as [string],
        }),
      }),
    });
    const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(turn(MESSAGE));
    expect(outcome).toMatchObject({
      next: { kind: "pending" },
      pending: {
        question: "Approve this change?",
        form: {
          kind: "confirm",
          summary: "the change deletes records",
          approve: "Approve",
          reject: "Reject",
        },
        state: { kind: "approval", confirmation: { assessmentId: `aa2_b3:${"e".repeat(32)}` } },
      },
    });
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("uncovered under classifier-then-agent: the covered part goes to the draft and Pi gets the packet", async () => {
    const h = await harness();
    const message = `${MESSAGE} and a burndown chart`;
    const outcome = await controllerFor(
      h,
      scriptedClassifier({ ...ARCHIVE_SCRIPT, leftover: "burndown chart" }),
    ).run(turn(message, { route: "classifier-then-agent" }));
    expect(outcome.next.kind).toBe("handoff");
    const prompt = (outcome.next as { prompt: string }).prompt;
    expect(prompt).toContain(`Original request (verbatim):\n\`\`\`\n${message}\n\`\`\`\n`);
    expect(prompt).toContain("- build RecordList of projects");
    expect(prompt).toContain('"burndown chart"');
    expect(prompt).toContain("The classifier's built part is in the working draft, not saved.");
    expect(prompt).toMatch(
      /Basis: program demo at head \S+; the working draft has unsaved edits\./u,
    );
    expect(prompt).toContain("This turn is draft-only");
    expect(await h.revisions()).toBe(1);
    expect(await h.draftMain()).toContain("<ProjectsRecordList />");
  }, 120_000);

  it("cancelled: an abort before the save leaves nothing saved or written", async () => {
    const h = await harness();
    const abort = new AbortController();
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT);
    const client = {
      configuration: classifier.client.configuration,
      ask: async (request: Parameters<typeof classifier.client.ask>[0]) => {
        const answered = await classifier.client.ask(request);
        abort.abort();
        return answered;
      },
    };
    await expect(
      createClassifierController({
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
        client,
        host: () => classifierHost(h.host),
        spellCheck: async () => false,
        catalog: programClassifierCatalog(() => h.service),
      }).run(turn(MESSAGE, { signal: abort.signal })),
    ).rejects.toThrow();
    expect(await h.revisions()).toBe(1);
    expect(await h.draftMain()).toBe(await h.headMain());
  }, 120_000);

  it("controller fault: a fill set the preparation refuses with a system fault stops coded", async () => {
    // A user-class refusal reaches the user unchanged (the new-collection page collision case); only a system one is KST_CLASSIFIER_CONTROLLER_FAILED.
    const h = await harness({
      wrap: (adapter) => ({
        ...adapter,
        async prepareTemplateFills() {
          return {
            kind: "refused" as const,
            diagnostics: [
              {
                code: "KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED",
                fault: "system" as const,
                message: "preview integrity failure",
                repair: { id: "report-system-fault", params: {} },
              },
            ],
          };
        },
      }),
    });
    const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(turn(MESSAGE));
    expect(outcome.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_CONTROLLER_FAILED",
        fault: "system",
        message: expect.stringContaining("KST_ACCEPTED_ARTIFACT_CORRESPONDENCE_FAILED"),
        repair: { params: { component: "classifier-controller", reason: "preparation-refused" } },
      },
    });
  }, 120_000);

  it("Classifier unavailable: a rejected key refuses KST_CLASSIFIER_UNAVAILABLE and builds nothing", async () => {
    const h = await harness();
    const outcome = await controllerFor(
      h,
      scriptedClassifier(ARCHIVE_SCRIPT, CLASSIFIER_CONFIGURATION, 401),
    ).run(turn(MESSAGE));
    expect(outcome.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_UNAVAILABLE",
        repair: { params: { reason: "rejected-key" } },
      },
    });
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("generation runs: a tie hands off under classifier-then-agent and ends coded under classifier-only", async () => {
    const h = await harness();
    // A tie on an optional slot (sortField, five options) still ends a classifier-only run: a template
    // default stands in only for a missing slot.
    const script: Script = {
      ...ARCHIVE_SCRIPT,
      rules: [
        {
          q: /RecordList of projects: The field records are sorted by/u,
          probabilities: [
            [/the field priority/u, 0.4],
            [/the field title/u, 0.3],
            [/default/u, 0.2],
          ],
        },
        ...ARCHIVE_SCRIPT.rules!,
      ],
    };
    // A run's packet states the request once (its instructions are the prompt itself) and ends with
    // the run's line, once.
    const run = {
      kind: "generate" as const,
      origin: "application" as const,
      instructions: MESSAGE,
      runLine: PROGRAM_GENERATION_MAY_ASK,
    };
    const handed = await controllerFor(h, scriptedClassifier(script)).run(
      turn(MESSAGE, { mode: "generation", route: "classifier-then-agent", generation: run }),
    );
    expect(handed.next.kind).toBe("handoff");
    const packet = (handed.next as { prompt: string }).prompt;
    expect(packet).toContain("the classifier could not decide sortField");
    const paragraphs = packet.split("\n\n");
    expect(paragraphs.slice(0, 3)).toEqual([
      "The classifier controller started this request and hands the rest to you.",
      `Original request (verbatim):\n\`\`\`\n${MESSAGE}\n\`\`\``,
      expect.stringMatching(/^The classifier's interpretations /u),
    ]);
    // The tied construction is the only one: nothing was written, so the turn is not draft-only.
    expect(handed.next).toMatchObject({ draftOnly: false });
    expect(packet).not.toContain("This turn is draft-only");
    expect(paragraphs.at(-1)).toBe(PROGRAM_GENERATION_MAY_ASK);
    expect(packet.split(MESSAGE)).toHaveLength(2);
    expect(packet.split(PROGRAM_GENERATION_MAY_ASK)).toHaveLength(2);
    expect(packet).not.toContain("Run instructions:");
    const ended = await controllerFor(h, scriptedClassifier(script)).run(
      turn(MESSAGE, { mode: "generation", route: "classifier-only" }),
    );
    expect(ended.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_UNDECIDED",
        repair: { params: { reason: "tie", question: "sortField" } },
      },
    });
    recorded(ended);
    // A repair is never rebuilt from templates: classifier-then-agent hands it to Pi with the run's instructions, classifier-only refuses.
    const generation = {
      kind: "repair" as const,
      origin: "application" as const,
      instructions: "Repair: the list crashes",
      runLine: PROGRAM_GENERATION_CANNOT_ASK,
    };
    const repaired = await controllerFor(h, scriptedClassifier(script)).run(
      turn(MESSAGE, { mode: "generation", route: "classifier-then-agent", generation }),
    );
    const repairPacket = (repaired.next as { prompt: string }).prompt.split("\n\n");
    // The packet's wording is pinned in classifier-handoff.test.ts; here only the run's instructions and the reason.
    expect(repairPacket).toEqual(
      expect.arrayContaining([
        "Run instructions:\n```\nRepair: the list crashes\n```",
        expect.stringMatching(
          /^Left to you [^\n]*: KST_CLASSIFIER_REQUEST_UNCOVERED: [^\n]*\(repair\)/u,
        ),
      ]),
    );
    // The classifier wrote nothing, so Pi's turn is not draft-only and the packet states no such rule.
    expect(repaired.next).toMatchObject({ kind: "handoff", draftOnly: false });
    expect(repairPacket.slice(5, -1)).toEqual([]);
    expect(repairPacket.at(-1)).toBe(PROGRAM_GENERATION_CANNOT_ASK);
    expect(
      (
        await controllerFor(h, scriptedClassifier(script)).run(
          turn(MESSAGE, { mode: "generation", route: "classifier-only", generation }),
        )
      ).next,
    ).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "repair" } },
      },
    });
    expect(await h.revisions()).toBe(1);
  }, 120_000);
});

describe("create form steps", () => {
  const message = `${MESSAGE} and a create button in two steps`;
  const script: Script = {
    ...ARCHIVE_SCRIPT,
    rules: [
      ...ARCHIVE_SCRIPT.rules!,
      {
        q: /RecordList of projects:.*Which item does the request ask for at toolbarActions\[0\], or end\?/u,
        pick: /^CreateRecordAction/u,
      },
      {
        q: /RecordList of projects:.*Which item does the request ask for at toolbarActions\[1\], or end\?/u,
        pick: "end",
      },
    ],
  };
  const asked = (classifier: ReturnType<typeof scriptedClassifier>) =>
    classifier.requests
      .flatMap((request) => Object.values(request.questions ?? {}))
      .map((question) => question.instructions);

  it("The classifier omits the optional steps slot: the create action saves as a single-page form", async () => {
    const h = await harness();
    const classifier = scriptedClassifier(script);
    const outcome = await controllerFor(h, classifier).run(turn(message));
    expect(outcome.next).toEqual({ kind: "done" });
    expect(asked(classifier).some((text) => /toolbarActions\[0\]/u.test(text))).toBe(true);
    expect(asked(classifier).some((text) => /Splits the form into pages/u.test(text))).toBe(false);
    const list = await h.headAt(instanceModule("projects-record-list"));
    expect(list).toContain("<CreateRecordForm dialog");
    expect(list).not.toContain("steps=");
  }, 120_000);

  it("classifier-then-agent leaves the steps to Pi with the create action in the draft", async () => {
    const h = await harness();
    const outcome = await controllerFor(
      h,
      scriptedClassifier({ ...script, leftover: "two steps" }),
    ).run(turn(message, { route: "classifier-then-agent" }));
    expect(outcome.next.kind).toBe("handoff");
    expect((outcome.next as { prompt: string }).prompt).toContain('"two steps"');
    expect(await h.revisions()).toBe(1);
    expect(await h.draftMain()).toContain("<ProjectsRecordList />");
    const draft = (await h.draftAt(instanceModule("projects-record-list")))!;
    expect(draft).toContain("<CreateRecordForm dialog");
    expect(draft).not.toContain("steps=");
  }, 120_000);
});

describe("tie rule", () => {
  it("membership: yes at 0.55 is a tie, 0.6 is decided", async () => {
    const h = await harness();
    const at = (yes: number) =>
      scriptedClassifier({
        ...ARCHIVE_SCRIPT,
        members: [],
        rules: [
          { q: /building block: RecordList of projects/u, probabilities: [["yes", yes]] },
          ...ARCHIVE_SCRIPT.rules!,
        ],
      });
    const tied = await controllerFor(h, at(0.55)).run(turn(MESSAGE));
    expect(tied).toMatchObject({
      next: { kind: "pending" },
      pending: {
        state: { kind: "tie", label: "RecordList of projects" },
        form: { kind: "pick", options: [{ key: "yes" }, { key: "no" }] },
      },
    });
    expect(await h.revisions()).toBe(1);
    expect((await controllerFor(h, at(0.6)).run(turn(MESSAGE))).next).toEqual({ kind: "done" });
  }, 120_000);

  it("a two-option slot at 0.52 / 0.48 is a tie", async () => {
    const h = await harness();
    const classifier = scriptedClassifier({
      ...ARCHIVE_SCRIPT,
      rules: [
        {
          q: /RecordList of projects: Show the records as a table or as cards/u,
          probabilities: [
            ['"table"', 0.52],
            ['"cards"', 0.48],
          ],
        },
        ...ARCHIVE_SCRIPT.rules!,
      ],
    });
    expect(await controllerFor(h, classifier).run(turn(MESSAGE))).toMatchObject({
      next: { kind: "pending" },
      pending: { state: { kind: "tie", label: "presentation" } },
    });
  }, 120_000);

  // An optional slot also offers the template default, so it is a Choice of three or more options.
  it.each([
    { yes: 0.52, no: 0.48, next: "done" },
    { yes: 0.49, no: 0.46, next: "pending" },
  ])(
    "an optional yes/no slot at $yes / $no is $next",
    async ({ yes, no, next }) => {
      const h = await harness();
      const classifier = scriptedClassifier({
        ...ARCHIVE_SCRIPT,
        rules: [
          {
            q: /RecordList of projects: True sorts from the largest/u,
            probabilities: [
              ["true", yes],
              ["false", no],
            ],
          },
          ...ARCHIVE_SCRIPT.rules!,
        ],
      });
      const outcome = await controllerFor(h, classifier).run(turn(MESSAGE));
      expect(outcome.next.kind).toBe(next);
    },
    120_000,
  );

  it("a placement tie in round 2 is routed like any tie; nothing is written", async () => {
    const other = `karst-programs/${PROGRAM}/Sidebar.tsx`;
    const h = await harness({
      extra: { path: other, source: "export function Sidebar() {\n  return <aside></aside>;\n}\n" },
    });
    const script: Script = {
      ...ARCHIVE_SCRIPT,
      rules: [
        {
          q: /Which component of the program should render/u,
          probabilities: [
            [/^Main in/u, 0.52],
            [/^Sidebar in/u, 0.48],
          ],
        },
        ...ARCHIVE_SCRIPT.rules!,
      ],
    };
    const before = await h.headMain();
    const chat = await controllerFor(h, scriptedClassifier(script)).run(turn(MESSAGE));
    expect(chat).toMatchObject({
      next: { kind: "pending" },
      pending: {
        state: { kind: "tie", label: "placement" },
        form: {
          kind: "pick",
          options: [{ label: `Main in ${MAIN}` }, { label: `Sidebar in ${other}` }],
        },
      },
    });
    const handed = await controllerFor(h, scriptedClassifier(script)).run(
      turn(MESSAGE, { mode: "generation", route: "classifier-then-agent" }),
    );
    expect((handed.next as { prompt: string }).prompt).toContain(
      "The classifier wrote nothing to the working draft",
    );
    expect(
      (
        await controllerFor(h, scriptedClassifier(script)).run(
          turn(MESSAGE, { mode: "generation", route: "classifier-only" }),
        )
      ).next,
    ).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_UNDECIDED",
        repair: { params: { reason: "tie", question: "placement" } },
      },
    });
    // Partly covered under classifier-then-agent: the tie leaves the draft untouched too.
    const partial = await controllerFor(
      h,
      scriptedClassifier({ ...script, leftover: "burndown chart" }),
    ).run(turn(`${MESSAGE} and a burndown chart`, { route: "classifier-then-agent" }));
    expect((partial.next as { prompt: string }).prompt).toContain(
      "could not decide where to place it",
    );
    expect(await h.revisions()).toBe(1);
    expect(await h.draftMain()).toBe(before);
  }, 120_000);

  it("never offers a placed template instance's root as a placement", async () => {
    const other = `karst-programs/${PROGRAM}/Sidebar.tsx`;
    const h = await harness({
      extra: { path: other, source: "export function Sidebar() {\n  return <aside></aside>;\n}\n" },
    });
    const placing = (main: number): Script => ({
      ...ARCHIVE_SCRIPT,
      rules: [
        {
          q: /Which component of the program should render/u,
          probabilities: [
            [/^Main in/u, main],
            [/^Sidebar in/u, 1 - main],
          ],
        },
        ...ARCHIVE_SCRIPT.rules!,
      ],
    });
    expect(
      (await controllerFor(h, scriptedClassifier(placing(0.9))).run(turn(MESSAGE))).next,
    ).toEqual({ kind: "done" });
    // The instance's root is an exported function component of its own module.
    expect(await h.headAt(instanceModule("projects-record-list"))).toContain(
      "export function ProjectsRecordList()",
    );
    const tied = await controllerFor(h, scriptedClassifier(placing(0.52))).run(turn(MESSAGE));
    const form = tied.pending!.form;
    expect(tied).toMatchObject({ pending: { state: { kind: "tie", label: "placement" } } });
    expect(form.kind === "pick" ? form.options.map((row) => row.label) : form).toEqual([
      `Main in ${MAIN}`,
      `Sidebar in ${other}`,
    ]);
  }, 120_000);
});

describe("budgets and bases", () => {
  it("keeps short spans under the cap: a single name survives a long request", () => {
    const message =
      "Please build me a projects table that shows every project title with its status and priority, sorted by " +
      "priority from highest to lowest, presented as cards rather than a table, with an archive button on each row, and only " +
      "include projects owned by Smith that are still active this quarter";
    expect(message.split(/\s+/u).length).toBeGreaterThan(45);
    const pool = buildClassifierSpanPool(message, { maxSpans: 40 });
    expect(pool.omitted).toBeGreaterThan(0);
    expect(pool.spans).toEqual(expect.arrayContaining(["Smith", "archive", "priority"]));
  });

  it("refuses over-budget when a Choice exceeds the option limit, and marks over-limit slots unfillable", async () => {
    const h = await harness();
    const configuration = { ...CLASSIFIER_CONFIGURATION, maxChoiceOptions: 4 };
    // The leftover Choice (every span plus two) fits no request alone.
    const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT, configuration)).run(
      turn(MESSAGE),
    );
    expect(outcome.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_CONTROLLER_FAILED",
        message: expect.stringContaining("the question leftover"),
        repair: { params: { reason: "over-budget" } },
      },
    });
    recorded(outcome);
    const handed = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT, configuration)).run(
      turn(MESSAGE, { route: "classifier-then-agent" }),
    );
    expect(handed.next.kind).toBe("handoff");
    expect((handed.next as { prompt: string }).prompt).toContain(
      "The classifier wrote nothing to the working draft.",
    );
    expect(await h.revisions()).toBe(1);
    const views = [
      {
        id: "field",
        kind: "field-path",
        required: true,
        type: "string",
        dependsOn: [],
        candidates: Array.from({ length: 300 }, (_, index) => ({ value: `f${index}` })),
      },
    ];
    const pool = await buildClassifierConstructionPool(
      {
        list: async () => [
          {
            template: { library: "Wide" },
            description: null,
            slots: [{ id: "field", kind: "field-path", required: true }],
          },
        ],
        read: async () => views,
        expressionSlot: async () => undefined,
      },
      255,
    );
    expect(pool).toMatchObject({
      constructions: [
        { slots: [{ kind: "unfillable", reason: "300 options exceed one Choice (255)" }] },
      ],
    });
  }, 120_000);

  it("refuses over-budget for one question beside its state, and names the state when it leaves room for none", async () => {
    const h = await harness();
    const sentClassifier = scriptedClassifier(ARCHIVE_SCRIPT);
    expect((await controllerFor(h, sentClassifier).run(turn(MESSAGE))).next).toEqual({
      kind: "done",
    });
    const beside = sentClassifier.requests.flatMap((request) =>
      Object.values(request.questions).map(
        (question) =>
          estimateClassifierTokens(JSON.stringify(request.state)) +
          estimateClassifierTokens(JSON.stringify(question)),
      ),
    );
    // One token under the largest state-plus-question the turn sent: that question fits no request.
    // The refused turns run on the program before that save: the state lists the program's modules
    // and exports, which the saved instance module grows.
    const fresh = await harness();
    const tight = {
      ...CLASSIFIER_CONFIGURATION,
      maxStateAndQuestionTokens: Math.max(...beside) - 1,
    };
    const question = await controllerFor(fresh, scriptedClassifier(ARCHIVE_SCRIPT, tight)).run(
      turn(MESSAGE),
    );
    expect(question.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_CONTROLLER_FAILED",
        message: expect.stringContaining("the question "),
        repair: { params: { reason: "over-budget" } },
      },
    });
    recorded(question);
    const state = estimateClassifierTokens(JSON.stringify(sentClassifier.requests[0]!.state));
    const full = await controllerFor(
      fresh,
      scriptedClassifier(ARCHIVE_SCRIPT, {
        ...CLASSIFIER_CONFIGURATION,
        maxStateAndQuestionTokens: state,
      }),
    ).run(turn(MESSAGE));
    expect(full.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_CONTROLLER_FAILED",
        message: expect.stringContaining(`the request state is about ${state} tokens`),
      },
    });
    expect(await fresh.revisions()).toBe(1);
  }, 120_000);

  it("refuses an invalidated draft with the head refusal before asking the classifier", async () => {
    const gate = { held: false };
    const h = await harness({ wrap: holding(gate) });
    gate.held = true;
    await h.call("source_edit", {
      files: [
        {
          kind: "replace",
          path: MAIN,
          replacements: [{ oldText: "Projects", newText: "Pending" }],
        },
      ],
    });
    gate.held = false;
    const head = (await h.service.open(PROGRAM))!.head.revisionId;
    const moved = await h.service.update({
      programId: PROGRAM,
      expectedHead: head,
      files: [{ path: MAIN, source: MAIN_SOURCE.replace("Projects", "Moved") }],
    });
    if (moved.kind !== "saved") throw new Error(JSON.stringify(moved));
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT);
    const outcome = await controllerFor(h, classifier).run(turn(MESSAGE));
    expect(outcome.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_PROGRAM_HEAD_CONFLICT",
        fault: "user",
        repair: { params: { reason: "stale-head", currentHead: moved.revision.revisionId } },
      },
    });
    expect(classifier.requests).toHaveLength(0);
  }, 120_000);

  it("a generation run does not write into a dirty draft", async () => {
    const gate = { held: false };
    const h = await harness({ wrap: holding(gate) });
    gate.held = true;
    await h.call("source_edit", {
      files: [
        {
          kind: "replace",
          path: MAIN,
          replacements: [{ oldText: "Projects", newText: "Pending" }],
        },
      ],
    });
    gate.held = false;
    const draft = await h.draftMain();
    // No user can Accept the draft in a run: classifier-only ends coded, classifier-then-agent hands off writing nothing.
    const ended = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(
      turn(MESSAGE, { mode: "generation", route: "classifier-only" }),
    );
    expect(ended.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_UNDECIDED",
        repair: { params: { reason: "dirty-draft", question: "working draft" } },
      },
    });
    recorded(ended);
    const handed = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(
      turn(MESSAGE, { mode: "generation", route: "classifier-then-agent" }),
    );
    expect((handed.next as { prompt: string }).prompt).toContain(
      "The classifier wrote nothing to the working draft",
    );
    expect(await h.draftMain()).toBe(draft);
    expect(await h.revisions()).toBe(1);
  }, 120_000);
});

describe("Program mount context in classifier handoff", () => {
  it("carries application source and props through a classifier to Pi handoff", async () => {
    const h = await harness();
    const classifier = scriptedClassifier({ leftover: "burndown chart" });
    const instructions = "Build a burndown chart\n\n" + programMountContextMessage(MOUNT_CONTEXT);
    const outcome = await controllerFor(h, classifier).run(
      turn("a burndown chart", {
        mode: "generation",
        route: "classifier-then-agent",
        generation: {
          kind: "generate",
          origin: "application",
          instructions,
          runLine: PROGRAM_GENERATION_MAY_ASK,
          mountContext: MOUNT_CONTEXT,
        },
      }),
    );
    expect(outcome.next.kind).toBe("handoff");
    if (outcome.next.kind !== "handoff") throw new Error(outcome.summary);
    expect(outcome.next.prompt).toContain(instructions);
    expect(classifier.requests.length).toBeGreaterThan(0);
    for (const request of classifier.requests)
      expect(request.state.mount_context).toEqual(MOUNT_CONTEXT);
    expect(await h.revisions()).toBe(1);
  }, 120_000);
});

describe("generation runs on a fresh reservation", () => {
  async function run(script: Script) {
    const h = await harness({ create: false });
    const root = await mkdtemp(join(tmpdir(), "karst-classifier-generation-"));
    const project = { root, karstDirectory: join(root, ".karst") };
    await mkdir(join(project.karstDirectory, "state"), { recursive: true });
    const lease = await acquireProjectMutationLease(project);
    cleanup.push(async () => {
      await lease.close();
      await rm(root, { recursive: true, force: true });
    });
    const generation = new FsProgramGenerationStore(project, lease, {
      createCheck: permissiveCreateCheckForTest,
      programHead: async (id) => (await h.service.open(id))?.head.revisionId ?? null,
    });
    // The runtime's wrapper: a saved result of the run's conversation settles the run.
    const host = {
      ...h.host,
      async mutate(...args: Parameters<typeof h.host.mutate>) {
        const runId = runner.runningRunId(PROGRAM)!;
        await generation.recordSubmission(PROGRAM, runId);
        const result = await h.host.mutate(...args);
        await runner.sourceSettled(PROGRAM, result as SourceTargetResultV1);
        return result;
      },
    };
    const prompts: string[] = [];
    const classifier = scriptedClassifier(script);
    const controller = createClassifierController({
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      client: classifier.client,
      host: () => classifierHost(host),
      spellCheck: async () => false,
      catalog: programClassifierCatalog(() => h.service),
    });
    const state = { connection: "idle", contextToken: null } as const;
    const child = fakeProgramChild({
      async classifierTurn(_programId, input, signal) {
        const outcome: ClassifierTurnOutcome = await controller.run(
          turn(input.prompt ?? input.generation.instructions, {
            mode: "generation",
            route: "classifier-only",
            generation: input.generation,
            signal,
          }),
        );
        if (outcome.next.kind === "handoff") throw new Error("classifier-only never hands off");
        const step: ClassifierTurnStep =
          outcome.next.kind === "pending"
            ? { kind: "pending", question: outcome.pending!.question, turnId: "classifier_1" }
            : outcome.next;
        return { step, state };
      },
      routedCommand: async (_programId, request) => {
        if (request.command.type === "prompt") prompts.push(request.command.message);
        return { response: { id: request.id, ok: true, command: "prompt" }, state };
      },
    });
    const runner = createProgramGeneration({
      service: h.service,
      generation,
      sessions: () => child,
      mintRunId: () => "run-1",
      ids: createProgramIds({
        lifetimes: createProgramLifetimes({ durable: h.service }),
        durable: {
          open: h.service.open,
          list: h.service.list,
          detachName: async () => {
            throw new Error("no reset here");
          },
        },
        generation,
      }),
    });
    cleanup.push(async () => {
      runner.close();
    });
    await runner.recover();
    expect(
      (
        await runner.generate({
          origin: "application",
          programId: PROGRAM,
          prompt: "a projects table with a welcome banner",
          mountContext: MOUNT_CONTEXT,
        })
      ).ok,
    ).toBe(true);
    await runner.idle();
    expect(classifier.requests.length).toBeGreaterThan(0);
    for (const request of classifier.requests)
      expect(request.state.mount_context).toEqual(MOUNT_CONTEXT);
    return { h, runner, prompts };
  }

  it("creates the program from two templates in one revision", async () => {
    const { h, runner, prompts } = await run({
      members: ["RecordList of projects", "Banner"],
      rules: [{ q: /Banner: The banner text/u, pick: '"welcome banner"' }],
    });
    const status = await runner.status({ programId: PROGRAM });
    expect(status.run).toMatchObject({ status: "settled", settledRevisionId: status.head });
    expect(await h.revisions()).toBe(1);
    const head = (await h.service.open(PROGRAM))!.head;
    expect(head.baseRevisionId).toBeNull();
    const main = await h.headMain();
    expect(main).toContain("export default function Main()");
    expect(main).toContain("<ProjectsRecordList />");
    expect(main).toContain("<Banner />");
    expect(prompts).toEqual([]);
  }, 120_000);
});

describe("spell check wiring", () => {
  /** "tabel" has two close suggestions, so the classifier is asked; every other word is known. */
  const lexicon: SpellingLexicon = {
    has: (word) => word.toLowerCase() !== "tabel",
    suggest: (word) =>
      word.toLowerCase() === "tabel"
        ? [
            { word: "table", cost: 100 },
            { word: "label", cost: 100 },
          ]
        : [],
  };

  it("loads nothing with the toggle off", async () => {
    const h = await harness();
    let calls = 0;
    const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT), {
      spellCheck: async () => false,
      checkSpelling: async (input) => {
        calls += 1;
        return createSpellChecker(async () => lexicon).check(input);
      },
    }).run(turn(MESSAGE));
    expect(outcome.next).toEqual({ kind: "done" });
    expect(calls).toBe(0);
    expect((outcome.trace as Record<string, any>).spelling).toMatchObject({
      enabled: false,
      changes: [],
    });
  }, 120_000);

  it("asks an ambiguous word as a classifier Choice and records the change in the trace", async () => {
    const h = await harness();
    const classifier = scriptedClassifier({
      ...ARCHIVE_SCRIPT,
      rules: [
        { q: /did the user mean one of these for "tabel"/u, pick: "table" },
        ...ARCHIVE_SCRIPT.rules!,
      ],
    });
    let known: readonly string[] = [];
    const checker = createSpellChecker(async () => lexicon);
    const outcome = await controllerFor(h, classifier, {
      spellCheck: async () => true,
      checkSpelling: (input) => {
        known = [...(input.knownWords ?? [])];
        return checker.check(input);
      },
    }).run(turn(`${MESSAGE} as a tabel`));
    expect(known).toEqual(
      expect.arrayContaining(["projects", "tasks", "status", "RecordList", "Main"]),
    );
    expect(Object.values(classifier.requests[0]!.questions)).toHaveLength(1);
    expect(classifier.requests[1]!.state.latest_message).toBe(`${MESSAGE} as a table`);
    expect((outcome.trace as Record<string, any>).spelling).toEqual({
      enabled: true,
      asked: 1,
      failed: false,
      ties: [],
      changes: [{ word: "tabel", replacement: "table", reason: "chosen" }],
    });
    recorded(outcome);
  }, 120_000);

  it("keeps a tied word as typed and traces the tie", async () => {
    const h = await harness();
    const classifier = scriptedClassifier({
      ...ARCHIVE_SCRIPT,
      rules: [
        {
          q: /did the user mean one of these for "tabel"/u,
          probabilities: [
            ["o0", 0.4],
            ["o1", 0.35],
            ["keep", 0.25],
          ],
        },
        ...ARCHIVE_SCRIPT.rules!,
      ],
    });
    const outcome = await controllerFor(h, classifier, {
      spellCheck: async () => true,
      checkSpelling: (input) => createSpellChecker(async () => lexicon).check(input),
    }).run(turn(`${MESSAGE} as a tabel`));
    expect(classifier.requests[1]!.state.latest_message).toBe(`${MESSAGE} as a tabel`);
    expect((outcome.trace as Record<string, any>).spelling).toMatchObject({
      ties: ["tabel"],
      changes: [],
    });
  }, 120_000);

  it("skips the check when the classifier is unavailable for it, and stops on abort", async () => {
    const h = await harness();
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT);
    let calls = 0;
    const flaky = {
      configuration: classifier.client.configuration,
      ask: async (request: Parameters<typeof classifier.client.ask>[0]) =>
        (calls += 1) === 1
          ? {
              ok: false as const,
              code: "KST_CLASSIFIER_UNAVAILABLE" as const,
              reason: "timeout" as const,
              message: "The classifier did not answer",
            }
          : classifier.client.ask(request),
    };
    const outcome = await createClassifierController({
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      client: flaky,
      host: () => classifierHost(h.host),
      catalog: programClassifierCatalog(() => h.service),
      spellCheck: async () => true,
      checkSpelling: (input) => createSpellChecker(async () => lexicon).check(input),
    }).run(turn(`${MESSAGE} as a tabel`));
    expect(outcome.next).toEqual({ kind: "done" });
    expect((outcome.trace as Record<string, any>).spelling).toMatchObject({
      skipped: "The classifier did not answer",
      changes: [],
    });
    recorded(outcome);
    const abort = new AbortController();
    const aborting = {
      configuration: classifier.client.configuration,
      ask: async () => {
        abort.abort();
        return {
          ok: false as const,
          code: "KST_CLASSIFIER_UNAVAILABLE" as const,
          reason: "aborted" as const,
          message: "cancelled",
        };
      },
    };
    await expect(
      createClassifierController({
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
        client: aborting,
        host: () => classifierHost(h.host),
        catalog: programClassifierCatalog(() => h.service),
        spellCheck: async () => true,
        checkSpelling: (input) => createSpellChecker(async () => lexicon).check(input),
      }).run(turn(`${MESSAGE} as a tabel`, { signal: abort.signal })),
    ).rejects.toThrow();
    // Only the first turn saved.
    expect(await h.revisions()).toBe(2);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// Pending questions and review rounds

/**
 * The host's next turn after `asked` was recorded: an answer (`classifier_answer`) or a typed reply. A key
 * answers a pick form, or a confirm form as `approve`/`reject`.
 */
function reply(
  asked: ClassifierTurnOutcome,
  message: string,
  answer?: string | ClassifierAnswerV1,
  extra: Partial<ClassifierTurnInput> = {},
): ClassifierTurnInput {
  expect(asked.next.kind).toBe("pending");
  const form = asked.pending!.form;
  const answered =
    typeof answer !== "string"
      ? answer
      : form.kind === "confirm"
        ? { confirm: answer === "approve" }
        : { option: answer };
  return turn(message, {
    pending: { turnId: "classifier_asked", request: "r", pending: asked.pending! },
    ...(answered === undefined ? {} : { answer: { turnId: "classifier_asked", answer: answered } }),
    ...extra,
  });
}
/** A pick question's options. */
const optionsOf = (asked: ClassifierTurnOutcome) => {
  const form = asked.pending!.form;
  if (form.kind !== "pick") throw new Error(`a ${form.kind} form has no options`);
  return form.options;
};
/** Logical phases; a catalog's added slots may split one phase across several bounded packets. */
const purposes = (outcome: ClassifierTurnOutcome): readonly string[] => {
  const packets: string[] = (outcome.trace as Record<string, any>).requests.map(
    (row: { purpose: string }) =>
      row.purpose.replace(/-(slots|items|change|membership|placement)-\d+$/u, "-$1"),
  );
  return packets.filter((purpose, index) => purpose !== packets[index - 1]);
};
const TITLE_TIE: Script = {
  ...ARCHIVE_SCRIPT,
  rules: [
    {
      q: /RecordList of projects: The field shown as each record's title/u,
      probabilities: [
        [/the field title/u, 0.4],
        [/the field status/u, 0.35],
        [/the field priority/u, 0.15],
        [/the field id/u, 0.1],
      ],
    },
    ...ARCHIVE_SCRIPT.rules!,
  ],
};
const optionKey = (asked: ClassifierTurnOutcome, label: string) =>
  optionsOf(asked).find((option) => option.label === label)!.key;

describe("pending questions", () => {
  it("a tie resolved by a picked option saves, asking the classifier nothing the question's turn already answered", async () => {
    const h = await harness();
    const asked = await controllerFor(h, scriptedClassifier(TITLE_TIE)).run(turn(MESSAGE));
    expect(asked.pending).toMatchObject({
      state: { kind: "tie", label: "titleField", fingerprint: { draft: "clean" } },
    });
    recorded(asked);
    // The same script would tie again; only the review, which that turn never reached, is asked.
    const outcome = await controllerFor(h, scriptedClassifier(TITLE_TIE)).run(
      reply(asked, "title", optionKey(asked, "title")),
    );
    expect(outcome).toMatchObject({
      next: { kind: "done" },
      summary:
        "Saved RecordList of projects (ProjectsRecordList) (review round 1: nothing missing)",
    });
    recorded(outcome);
    expect(purposes(outcome)).toEqual(["classifier-review-1"]);
    expect((outcome.trace as Record<string, any>).interpretations).toContain("  titleField: title");
    expect(await h.revisions()).toBe(2);
  }, 120_000);

  it("a missing slot answered by a typed reply resumes through the request kind", async () => {
    const h = await harness();
    const rules = [
      ...ARCHIVE_SCRIPT.rules!.filter((rule) => !String(rule.q).includes("The value")),
      {
        q: /rowActions\[0\] and rowActions\[0\]\/field status: The value the field is set to/u,
        pick: "missing",
      },
    ];
    const asked = await controllerFor(h, scriptedClassifier({ ...ARCHIVE_SCRIPT, rules })).run(
      turn("archived projects with a status button"),
    );
    expect(asked.pending).toMatchObject({
      state: { kind: "missing-slot" },
      form: { kind: "pick", options: [{ label: "active" }, { label: "archived" }] },
    });
    const classifier = scriptedClassifier({
      ...ARCHIVE_SCRIPT,
      kind: "answer",
      rules: [{ q: /which option does it choose/u, pick: "archived" }, ...rules],
    });
    const outcome = await controllerFor(h, classifier).run(reply(asked, "set it to archived"));
    expect(outcome.next).toEqual({ kind: "done" });
    recorded(outcome);
    // Round 1's membership request classified the reply (the question and its options in the state); the resume asked only the review.
    expect(classifier.requests[0]!.state.pending_question).toEqual({
      question: asked.pending!.question,
      kind: "pick",
      options: ["active", "archived"],
    });
    expect(round1(classifier).some(([, question]) => question.criteria?.cancel !== undefined)).toBe(
      true,
    );
    expect(purposes(outcome)).toEqual(["classifier-round-1-membership", "classifier-review-1"]);
    const trace = outcome.trace as Record<string, any>;
    expect(trace.interpretations).toContain("  rowActions[0]/value: archived");
    expect(trace.questions.find((row: { id: string }) => row.id === "answer")).toMatchObject({
      group: "answer",
      used: true,
    });
    expect(await h.revisions()).toBe(2);
  }, 120_000);

  it("a partly covered classifier-only result is discarded, or kept as a working draft without saving", async () => {
    const h = await harness();
    const asked = await controllerFor(
      h,
      scriptedClassifier({ ...ARCHIVE_SCRIPT, leftover: "burndown chart" }),
    ).run(turn(`${MESSAGE} and a burndown chart`));
    expect(asked.pending).toMatchObject({ state: { kind: "partial" } });
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT);
    const discarded = await controllerFor(h, classifier).run(reply(asked, "Discard", "discard"));
    expect(discarded).toMatchObject({
      next: { kind: "done" },
      summary: expect.stringContaining("Discarded"),
    });
    recorded(discarded);
    expect(await h.draftMain()).toBe(await h.headMain());
    const kept = await controllerFor(h, classifier).run(reply(asked, "Keep as draft", "keep"));
    expect(kept).toMatchObject({
      next: { kind: "done" },
      summary: expect.stringContaining("Kept as a working draft"),
    });
    recorded(kept);
    expect(classifier.requests).toHaveLength(0);
    expect(await h.revisions()).toBe(1);
    expect(await h.draftMain()).toContain("<ProjectsRecordList />");
  }, 120_000);

  it("a dirty-draft result's Accept saves the whole draft once", async () => {
    const gate = { held: false };
    const h = await harness({ wrap: holding(gate) });
    gate.held = true;
    await h.call("source_edit", {
      files: [
        {
          kind: "replace",
          path: MAIN,
          replacements: [{ oldText: "Projects", newText: "Pending" }],
        },
      ],
    });
    gate.held = false;
    const asked = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(turn(MESSAGE));
    expect(asked.pending).toMatchObject({ state: { kind: "dirty-draft" } });
    expect((asked.pending!.state as Record<string, any>).fingerprint.catalog).toBeUndefined();
    const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(
      reply(asked, "Accept draft", "accept"),
    );
    expect(outcome).toMatchObject({
      next: { kind: "done" },
      summary: "Accepted the working draft",
    });
    recorded(outcome);
    expect(await h.revisions()).toBe(2);
    const main = await h.headMain();
    expect(main).toContain("Pending");
    expect(main).toContain("<ProjectsRecordList />");
  }, 120_000);

  it("an approval is resubmitted with its assessment on Approve, and saves nothing on Reject", async () => {
    const assessment = {
      assessmentId: `aa2_b3:${"e".repeat(32)}` as const,
      reasons: ["the change deletes records"] as [string],
    };
    const h = await harness({
      wrap: (adapter) => ({
        ...adapter,
        confirmationForPlan: () => assessment,
        confirmationPlan: (plan) => plan,
      }),
    });
    const asked = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(turn(MESSAGE));
    expect(asked.pending).toMatchObject({
      form: { kind: "confirm", approve: "Approve", reject: "Reject" },
      state: {
        kind: "approval",
        operation: "catalog-instance-create-set",
        confirmation: assessment,
      },
    });
    const rejected = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(
      reply(asked, "Reject", "reject"),
    );
    expect(rejected).toMatchObject({
      next: { kind: "done" },
      summary: "Rejected; nothing was saved",
    });
    recorded(rejected);
    expect(await h.revisions()).toBe(1);
    const approved = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(
      reply(asked, "Approve", "approve"),
    );
    expect(approved).toMatchObject({ next: { kind: "done" }, summary: "Saved after approval" });
    recorded(approved);
    expect(await h.revisions()).toBe(2);
    expect(await h.headMain()).toContain("<ProjectsRecordList />");
  }, 120_000);

  it("a typed reply to an approval sees its summary and buttons and answers it", async () => {
    const assessment = {
      assessmentId: `aa2_b3:${"e".repeat(32)}` as const,
      reasons: ["the change deletes records"] as [string],
    };
    const h = await harness({
      wrap: (adapter) => ({
        ...adapter,
        confirmationForPlan: () => assessment,
        confirmationPlan: (plan) => plan,
      }),
    });
    const asked = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(turn(MESSAGE));
    const classifier = scriptedClassifier({
      ...ARCHIVE_SCRIPT,
      kind: "answer",
      rules: [{ q: /which option does it choose/u, pick: "reject" }, ...ARCHIVE_SCRIPT.rules!],
    });
    const rejected = await controllerFor(h, classifier).run(reply(asked, "no, keep the records"));
    expect(rejected).toMatchObject({
      next: { kind: "done" },
      summary: "Rejected; nothing was saved",
    });
    expect(classifier.requests[0]!.state.pending_question).toEqual({
      question: "Approve this change?",
      kind: "confirm",
      summary: "the change deletes records",
      options: ["Approve", "Reject"],
    });
    expect(
      round1(classifier).find(([, question]) =>
        /which option does it choose/u.test(question.instructions),
      )![1].criteria,
    ).toEqual({ approve: "Approve", reject: "Reject" });
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("a typed new request discards the question and is built as a request of its own", async () => {
    const h = await harness();
    const asked = await controllerFor(h, scriptedClassifier(TITLE_TIE)).run(turn(MESSAGE));
    const classifier = scriptedClassifier({ members: ["RecordList of tasks"] });
    const outcome = await controllerFor(h, classifier).run(reply(asked, "a tasks table instead"));
    expect(outcome).toMatchObject({
      next: { kind: "done" },
      summary: expect.stringMatching(/^Saved RecordList of tasks/u),
    });
    expect(outcome.pending).toBeUndefined();
    recorded(outcome);
    expect(await h.revisions()).toBe(2);
    // The recorded new turn is now the newest; an option of the old question no longer resumes it.
    const stale = await controllerFor(h, classifier).run(
      turn("title", {
        pending: null,
        answer: { turnId: "classifier_asked", answer: { option: optionKey(asked, "title") } },
      }),
    );
    expect(stale.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        fault: "user",
        repair: { id: "resend-classifier-request", params: { changed: "superseded" } },
      },
    });
    recorded(stale);
    expect(await h.revisions()).toBe(2);
  }, 120_000);

  it("refuses a resume whose schema or head changed since the question", async () => {
    const h = await harness();
    const asked = await controllerFor(h, scriptedClassifier(TITLE_TIE)).run(turn(MESSAGE));
    const classifier = scriptedClassifier(TITLE_TIE);
    // A building block gone from the catalog: the pool the question offered changed.
    const narrowed: ClassifierCatalogOpener = async (input) => {
      const port = await programClassifierCatalog(() => h.service)(input);
      if ("refused" in port) return port;
      return {
        ...port,
        async list() {
          const listed = await port.list();
          return "refused" in listed
            ? listed
            : listed.filter((row) => !JSON.stringify(row.template).includes("Banner"));
        },
      };
    };
    const schema = await controllerFor(h, classifier, { catalog: narrowed }).run(
      reply(asked, "title", optionKey(asked, "title")),
    );
    expect(schema.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "schema" } },
      },
    });
    recorded(schema);
    const head = (await h.service.open(PROGRAM))!.head.revisionId;
    const moved = await h.service.update({
      programId: PROGRAM,
      expectedHead: head,
      files: [{ path: MAIN, source: MAIN_SOURCE.replace("Projects", "Moved") }],
    });
    if (moved.kind !== "saved") throw new Error(JSON.stringify(moved));
    const stale = await controllerFor(h, classifier).run(
      reply(asked, "title", optionKey(asked, "title")),
    );
    expect(stale.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "head" } },
      },
    });
    recorded(stale);
    expect(classifier.requests).toHaveLength(0);
    expect(await h.revisions()).toBe(2);
  }, 120_000);
});

// An interactive run asks where a chat asks; a reply inside the run is classified against the run's
// own question, and a non-answer supersedes it.
describe("replies inside an interactive run", () => {
  const RUN = {
    kind: "generate" as const,
    origin: "application" as const,
    instructions: MESSAGE,
    runLine: PROGRAM_GENERATION_MAY_ASK,
    interactive: true as const,
  };
  const inRun = {
    mode: "generation" as const,
    route: "classifier-then-agent" as const,
    generation: RUN,
  };

  it("asks a tie instead of handing it to Pi, and the run's answer resumes it and saves", async () => {
    const h = await harness();
    const asked = await controllerFor(h, scriptedClassifier(TITLE_TIE)).run(turn(MESSAGE, inRun));
    expect(asked).toMatchObject({
      next: { kind: "pending" },
      pending: { form: { kind: "pick" }, state: { kind: "tie", label: "titleField" } },
    });
    // The user reads the slot's own words, not its name.
    expect(asked.pending!.question).toBe(
      "RecordList of projects: The field shown as each record's title (first column or card title)?",
    );
    recorded(asked);
    const outcome = await controllerFor(h, scriptedClassifier(TITLE_TIE)).run(
      reply(asked, "title", optionKey(asked, "title"), inRun),
    );
    expect(outcome).toMatchObject({
      next: { kind: "done" },
      summary: expect.stringMatching(/^Saved RecordList of projects/u),
    });
    expect(await h.revisions()).toBe(2);
  }, 120_000);

  it("a typed reply is classified against the run's question: cancel drops it, a new request supersedes it and builds nothing", async () => {
    const h = await harness();
    const asked = await controllerFor(h, scriptedClassifier(TITLE_TIE)).run(turn(MESSAGE, inRun));
    const cancelled = await controllerFor(
      h,
      scriptedClassifier({ ...TITLE_TIE, kind: "cancel" }),
    ).run(reply(asked, "never mind", undefined, inRun));
    expect(cancelled.next).toEqual({ kind: "done", dropped: true });
    const classifier = scriptedClassifier({ members: ["RecordList of tasks"] });
    const superseded = await controllerFor(h, classifier).run(
      reply(asked, "a tasks table instead", undefined, inRun),
    );
    expect(superseded.next).toEqual({ kind: "superseded", message: "a tasks table instead" });
    expect(superseded.pending).toBeUndefined();
    // Only round 1 was asked: no slot, placement or review.
    expect(purposes(superseded)).toEqual(["classifier-round-1-membership"]);
    // In chat the same reply is built as a request of its own.
    const built = await controllerFor(
      h,
      scriptedClassifier({ members: ["RecordList of tasks"] }),
    ).run(reply(asked, "a tasks table instead"));
    expect(built.next).toEqual({ kind: "done" });
    expect(await h.revisions()).toBe(2);
  }, 120_000);
});

describe("typed replies and stale questions", () => {
  const RULES = [
    ...ARCHIVE_SCRIPT.rules!.filter((rule) => !String(rule.q).includes("The value")),
    {
      q: /rowActions\[0\] and rowActions\[0\]\/field status: The value the field is set to/u,
      pick: "missing" as const,
    },
  ];
  /** A missing-slot question: which value the status button sets. */
  async function missingSlot(h: Harness) {
    const asked = await controllerFor(
      h,
      scriptedClassifier({ ...ARCHIVE_SCRIPT, rules: RULES }),
    ).run(turn("archived projects with a status button"));
    expect(asked.pending).toMatchObject({ state: { kind: "missing-slot" } });
    return asked;
  }
  const KIND = /^What is the latest message doing\?$/u;
  const ANSWER = { q: /which option does it choose/u, pick: "archived" };

  it("a typed reply whose kind ties is asked first, before an uncovered part; answer and cancel resume it", async () => {
    const h = await harness();
    const asked = await missingSlot(h);
    // answer 0.4, new 0.35, cancel 0.25: a three-way tie, while the leftover names a span.
    const tied = await controllerFor(
      h,
      scriptedClassifier({
        ...ARCHIVE_SCRIPT,
        leftover: "burndown chart",
        rules: [
          {
            q: KIND,
            probabilities: [
              ["answer", 0.4],
              ["new", 0.35],
              ["cancel", 0.25],
            ],
          },
          ANSWER,
          ...RULES,
        ],
      }),
    ).run(reply(asked, "archived, and a burndown chart"));
    expect(tied).toMatchObject({
      next: { kind: "pending" },
      pending: {
        form: {
          kind: "pick",
          options: [
            { key: "answer", label: `An answer to: ${asked.pending!.question}` },
            { key: "new" },
            { key: "cancel" },
          ],
        },
        state: {
          kind: "tie",
          question: "q1",
          answering: { pending: { question: asked.pending!.question } },
        },
      },
    });
    recorded(tied);
    expect(await h.revisions()).toBe(1);
    // The kind tie keeps the earlier question: cancel drops it, answer resumes it with the reply's pick.
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT);
    const cancelled = await controllerFor(h, classifier).run(
      reply(tied, "Drop the question", "cancel"),
    );
    expect(cancelled).toMatchObject({
      next: { kind: "done" },
      summary: "Dropped the question; nothing was built",
    });
    recorded(cancelled);
    expect(classifier.requests).toHaveLength(0);
    const answered = await controllerFor(h, classifier).run(reply(tied, "An answer", "answer"));
    expect(answered.next).toEqual({ kind: "done" });
    recorded(answered);
    expect(purposes(answered)).toEqual(["classifier-review-1"]);
    expect((answered.trace as Record<string, any>).interpretations).toContain(
      "  rowActions[0]/value: archived",
    );
    expect(await h.revisions()).toBe(2);
  }, 120_000);

  it("a typed cancel drops the question and builds nothing", async () => {
    const h = await harness();
    const asked = await missingSlot(h);
    const outcome = await controllerFor(
      h,
      scriptedClassifier({ ...ARCHIVE_SCRIPT, kind: "cancel", rules: RULES }),
    ).run(reply(asked, "never mind"));
    expect(outcome).toMatchObject({
      next: { kind: "done" },
      summary: "Dropped the question; nothing was built",
    });
    expect(outcome.pending).toBeUndefined();
    recorded(outcome);
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("a form's Cancel drops the question without asking the classifier; an answer of another form's kind is unreadable", async () => {
    const h = await harness();
    const asked = await missingSlot(h);
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT);
    const cancelled = await controllerFor(h, classifier).run(
      reply(asked, "Cancelled the question", { cancel: true }),
    );
    expect(cancelled).toMatchObject({
      next: { kind: "done" },
      summary: "Dropped the question; nothing was built",
    });
    recorded(cancelled);
    const wrong = await controllerFor(h, classifier).run(
      reply(asked, "Approve", { confirm: true }),
    );
    expect(wrong.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "unreadable" } },
      },
    });
    expect(classifier.requests).toHaveLength(0);
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("a typed answer that ties between the options asks the same question again", async () => {
    const h = await harness();
    const asked = await missingSlot(h);
    const outcome = await controllerFor(
      h,
      scriptedClassifier({
        ...ARCHIVE_SCRIPT,
        kind: "answer",
        rules: [
          {
            q: /which option does it choose/u,
            probabilities: [
              ["active", 0.5],
              ["archived", 0.5],
            ],
          },
          ...RULES,
        ],
      }),
    ).run(reply(asked, "either"));
    expect(outcome).toMatchObject({
      next: { kind: "pending" },
      summary: expect.stringContaining("Asked again"),
    });
    expect(outcome.pending).toEqual(asked.pending);
    recorded(outcome);
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("an edit after a dirty-draft question makes its Accept stale", async () => {
    const gate = { held: false };
    const h = await harness({ wrap: holding(gate) });
    gate.held = true;
    await h.call("source_edit", {
      files: [
        {
          kind: "replace",
          path: MAIN,
          replacements: [{ oldText: "Projects", newText: "Pending" }],
        },
      ],
    });
    gate.held = false;
    const asked = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(turn(MESSAGE));
    expect(asked.pending).toMatchObject({ state: { kind: "dirty-draft" } });
    gate.held = true;
    await h.call("source_edit", {
      files: [
        { kind: "replace", path: MAIN, replacements: [{ oldText: "Pending", newText: "Edited" }] },
      ],
    });
    gate.held = false;
    const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(
      reply(asked, "Accept draft", "accept"),
    );
    expect(outcome.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "draft" } },
      },
    });
    recorded(outcome);
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("refuses an old-format state and an option the question does not offer as unreadable", async () => {
    const h = await harness();
    const asked = await missingSlot(h);
    const old = {
      ...asked,
      pending: {
        ...asked.pending!,
        state: { ...(asked.pending!.state as Record<string, unknown>), format: 1 },
      },
    };
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT);
    const oldFormat = await controllerFor(h, classifier).run(
      reply(old as ClassifierTurnOutcome, "archived", optionsOf(asked)[1]!.key),
    );
    expect(oldFormat.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "unreadable" } },
      },
    });
    recorded(oldFormat);
    const unknown = await controllerFor(h, classifier).run(reply(asked, "archived", "o99"));
    expect(unknown.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "unreadable" } },
      },
    });
    expect(classifier.requests).toHaveLength(0);
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("an approval whose assessment changed is asked again and says why", async () => {
    let assessment = {
      assessmentId: `aa2_b3:${"e".repeat(32)}` as const,
      reasons: ["the change deletes records"] as [string],
    };
    const h = await harness({
      wrap: (adapter) => ({
        ...adapter,
        confirmationForPlan: () => assessment,
        confirmationPlan: (plan) => plan,
      }),
    });
    const asked = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(turn(MESSAGE));
    assessment = { ...assessment, reasons: ["the change deletes every record"] };
    const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(
      reply(asked, "Approve", "approve"),
    );
    expect(outcome).toMatchObject({
      next: { kind: "pending" },
      summary: expect.stringContaining("The assessment changed since your approval"),
      pending: {
        question: "The assessment changed since your approval. Approve this change?",
        form: { kind: "confirm", summary: "the change deletes every record" },
        state: { kind: "approval" },
      },
    });
    recorded(outcome);
    expect(await h.revisions()).toBe(1);
  }, 120_000);
});

describe("review rounds", () => {
  function counting(h: Harness) {
    const calls: string[] = [];
    const host = {
      ...h.host,
      async mutate(...args: Parameters<typeof h.host.mutate>) {
        calls.push(args[1].operation ?? "source");
        return h.host.mutate(...args);
      },
    };
    return { calls, host: () => classifierHost(host) };
  }

  it("adds a dropped part as a second root in round two and saves the set once", async () => {
    const h = await harness();
    const save = counting(h);
    const outcome = await controllerFor(
      h,
      scriptedClassifier({
        members: ["RecordList of projects"],
        review: [{ leftover: "tasks table", next: /^RecordList of tasks/u }],
      }),
      { host: save.host },
    ).run(turn("a projects table and a tasks table"));
    expect(outcome).toMatchObject({
      next: { kind: "done" },
      summary: expect.stringMatching(
        /^Saved RecordList of projects and RecordList of tasks .*review round 2: nothing missing/u,
      ),
    });
    recorded(outcome);
    const trace = outcome.trace as Record<string, any>;
    expect(trace.reviews).toMatchObject([
      {
        round: 1,
        unsatisfied: "tasks table",
        added: [idOf(trace, "RecordList of tasks")],
        verdict: "continue",
      },
      { round: 2, verdict: "done" },
    ]);
    // Round 1 asked only the projects list's slots; the tasks list's are asked when review adds it.
    expect(purposes(outcome)).toEqual([
      "classifier-round-1-membership",
      "classifier-round-1-slots",
      "classifier-review-1",
      "classifier-review-1-slots",
      "classifier-review-2",
    ]);
    expect(trace.selected).toEqual([
      idOf(trace, "RecordList of projects"),
      idOf(trace, "RecordList of tasks"),
    ]);
    expect(save.calls).toEqual(["catalog-instance-create-set"]);
    expect(await h.revisions()).toBe(2);
    expect(await h.headMain()).toContain("<ProjectsRecordList />");
    expect(await h.headMain()).toContain("<TasksRecordList />");
  }, 120_000);

  it("a false approval is an explicit done with the recorded review answers", async () => {
    const h = await harness();
    const outcome = await controllerFor(
      h,
      scriptedClassifier({ members: ["RecordList of projects"] }),
    ).run(turn("a projects table and a tasks table"));
    expect(outcome).toMatchObject({
      next: { kind: "done" },
      summary: expect.stringContaining("review round 1: nothing missing"),
    });
    const trace = ownHelmClassifierTraceV1(recorded(outcome).trace);
    expect(trace.reviews).toHaveLength(1);
    const [review] = trace.reviews!;
    expect(review).toMatchObject({ round: 1, verdict: "done" });
    expect(review!.unsatisfied).toBeUndefined();
    expect(
      review!.questions.map((row) => [
        row.label,
        (row.answer as unknown as { top: { key: string }[] }).top[0]!.key,
        row.used,
      ]),
    ).toEqual([
      ["review 1 leftover", "none", true],
      ["review 1 next step", "none", true],
    ]);
    expect(trace.selected).toEqual([
      idOf(outcome.trace as Record<string, any>, "RecordList of projects"),
    ]);
  }, 120_000);

  it("ends uncovered when the review rounds run out, keeping the set for the user's choice", async () => {
    const h = await harness();
    const save = counting(h);
    const outcome = await controllerFor(
      h,
      scriptedClassifier({
        members: ["RecordList of projects"],
        rules: [{ q: /Banner: The banner text/u, pick: '"welcome banner"' }],
        review: [
          { leftover: "tasks table", next: /^RecordList of tasks/u },
          { leftover: "welcome banner", next: /^Banner/u },
        ],
      }),
      { host: save.host, reviewRounds: 2 },
    ).run(turn("a projects table, a tasks table and a welcome banner"));
    expect(outcome).toMatchObject({
      next: { kind: "pending" },
      pending: {
        form: { kind: "pick", options: [{ key: "keep" }, { key: "discard" }] },
        state: {
          kind: "partial",
          diagnostic: {
            code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
            repair: { params: { reason: "review-budget", part: "welcome banner" } },
          },
        },
      },
    });
    recorded(outcome);
    expect((outcome.pending!.state as Record<string, any>).fills).toHaveLength(2);
    expect(
      (outcome.trace as Record<string, any>).reviews.map((row: { verdict: string }) => row.verdict),
    ).toEqual(["continue", "round-budget"]);
    expect(save.calls).toEqual([]);
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("stops when asking a built construction again changes nothing", async () => {
    const h = await harness();
    const outcome = await controllerFor(
      h,
      scriptedClassifier({
        ...ARCHIVE_SCRIPT,
        review: [{ leftover: "highest priority first", next: /^RecordList of projects/u }],
      }),
    ).run(turn(MESSAGE, { route: "classifier-only", mode: "generation" }));
    expect(outcome.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "review-unchanged", part: "highest priority first" } },
      },
    });
    recorded(outcome);
    expect(purposes(outcome)).toEqual([
      "classifier-round-1-membership",
      "classifier-round-1-slots",
      "classifier-round-1-items",
      "classifier-review-1",
      "classifier-review-1-change",
      "classifier-review-1-change-items",
    ]);
    expect((outcome.trace as Record<string, any>).reviews).toMatchObject([
      {
        round: 1,
        verdict: "unchanged",
        added: [idOf(outcome.trace as Record<string, any>, "RecordList of projects")],
      },
    ]);
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("a review tie is a pending question whose answer resumes the review", async () => {
    const h = await harness();
    const script: Script = {
      members: ["RecordList of projects"],
      rules: [
        {
          q: /^What should be built or changed next/u,
          probabilities: [
            [/^RecordList of tasks/u, 0.4],
            ["none", 0.35],
          ],
        },
      ],
    };
    const asked = await controllerFor(h, scriptedClassifier(script)).run(
      turn("a projects table and a tasks table"),
    );
    expect(asked.pending).toMatchObject({ state: { kind: "tie", question: "review1-next" } });
    expect((asked.trace as Record<string, any>).reviews).toMatchObject([
      { round: 1, verdict: "tie" },
    ]);
    recorded(asked);
    const outcome = await controllerFor(
      h,
      scriptedClassifier({ members: ["RecordList of projects"] }),
    ).run(reply(asked, "RecordList of tasks", optionKey(asked, "RecordList of tasks")));
    expect(outcome.next).toEqual({ kind: "done" });
    recorded(outcome);
    // The tie's turn never asked the tasks list's slots.
    expect(purposes(outcome)).toEqual(["classifier-review-1-slots", "classifier-review-2"]);
    expect(await h.headMain()).toContain("<ProjectsRecordList />");
    expect(await h.headMain()).toContain("<TasksRecordList />");
  }, 120_000);
});

describe("controller follow-ups", () => {
  it("a partly covered classifier-then-agent run on a dirty draft writes nothing", async () => {
    const gate = { held: false };
    const h = await harness({ wrap: holding(gate) });
    gate.held = true;
    await h.call("source_edit", {
      files: [
        {
          kind: "replace",
          path: MAIN,
          replacements: [{ oldText: "Projects", newText: "Pending" }],
        },
      ],
    });
    gate.held = false;
    const draft = await h.draftMain();
    const handed = await controllerFor(
      h,
      scriptedClassifier({ ...ARCHIVE_SCRIPT, leftover: "burndown chart" }),
    ).run(
      turn(`${MESSAGE} and a burndown chart`, {
        mode: "generation",
        route: "classifier-then-agent",
      }),
    );
    expect(handed.next.kind).toBe("handoff");
    expect((handed.next as { prompt: string }).prompt).toContain(
      "the conversation's working draft has unsaved edits",
    );
    recorded(handed);
    expect(await h.draftMain()).toBe(draft);
    expect(await h.revisions()).toBe(1);
  }, 120_000);

  it("passes a head that moved before the catalog read through as KST_PROGRAM_HEAD_CONFLICT", async () => {
    const h = await harness();
    const moved = {
      code: "KST_PROGRAM_HEAD_CONFLICT",
      fault: "user",
      message: "The target head moved",
      repair: {
        id: "refresh-program-head",
        params: { reason: "stale-head", programId: PROGRAM, currentHead: null },
      },
    };
    const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT), {
      catalog: async () => ({
        refused: [{ code: "KST_PROGRAM_HEAD_CONFLICT", message: "moved", diagnostic: moved }],
      }),
    }).run(turn(MESSAGE));
    expect(outcome.next).toEqual({ kind: "refused", diagnostic: moved });
    recorded(outcome);
  }, 120_000);

  // `[HUMAN]` 2026-11-28 (D7): a held history-sourced start's refusal ends a classifier-only turn
  // with the hold row and hands a classifier-then-agent turn to Pi, whose draft tools repair it. A
  // held folder start refuses on every route: the agent cannot attach, the person repairs the folder.
  it("hands a held history-sourced start's catalog refusal to Pi only on classifier-then-agent; a folder hold refuses on every route", async () => {
    const h = await harness();
    const hold = (sourceMode: "history" | "folder") => ({
      code: "KST_STARTUP_UPGRADE_HELD",
      fault: "user",
      message: "The start is held",
      repair: {
        id: "repair-held-source",
        params: { reason: "installed-dependencies", sourceMode },
      },
    });
    const run = (
      sourceMode: "history" | "folder",
      route: "classifier-only" | "classifier-then-agent",
    ) =>
      controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT), {
        catalog: async () => ({
          refused: [
            { code: "KST_STARTUP_UPGRADE_HELD", message: "held", diagnostic: hold(sourceMode) },
          ],
        }),
      }).run(turn(MESSAGE, { route }));
    for (const [sourceMode, route] of [
      ["history", "classifier-only"],
      ["folder", "classifier-only"],
      ["folder", "classifier-then-agent"],
    ] as const) {
      const refused = await run(sourceMode, route);
      expect(refused.next, `${sourceMode} ${route}`).toEqual({
        kind: "refused",
        diagnostic: hold(sourceMode),
      });
      recorded(refused);
    }
    const handed = await run("history", "classifier-then-agent");
    expect(handed.summary).toBe("Handed to Pi: The start is held");
    expect(handed.next).toMatchObject({ kind: "handoff", draftOnly: false });
    const prompt = (handed.next as { readonly prompt: string }).prompt;
    expect(prompt).toContain(MESSAGE);
    expect(prompt).toContain("Left to you (why the classifier stopped): The start is held");
    // The basis and draft the turn observed before the catalog read refused.
    expect(prompt).toContain("; the working draft is clean.");
    expect(prompt).toContain("The classifier wrote nothing to the working draft.");
    recorded(handed);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// AppShell: a project target over the real project template
// filler; the host applies each fill set and keeps the resulting source.

const PROJECT_SNAPSHOT = {
  revision: 3,
  accepted: { ...SELECTOR },
  head: {
    sessionId: "templates",
    walEpoch: "epoch",
    seq: 0,
    projectId: `npr2_b3:${"c".repeat(32)}`,
  },
  derivationContextId: `dc1_b3:${"d".repeat(32)}`,
} as unknown as ProjectSnapshotV3;
const PROJECT_BASIS = {
  kind: "project",
  snapshot: PROJECT_SNAPSHOT,
} as unknown as SourceTargetBasisV1;
/** The accepted revision's execution defaults: what runs a project module without a directive. */
const ADMISSION = {
  defaultExecutor: { client: "esm", server: "esm" },
  interpreterProfile: "relaxed",
  ssr: false,
  candidateDiscoveryMode: "nf",
};
const PROJECT_SCHEMA = {
  path: "src/schema.ts",
  source:
    'import { collection } from "karst/db";\nexport const Projects = collection("projects", { title: { type: "text", required: true } });\n',
};
type ProjectFile = { readonly path: string; readonly source: string };
const FILE_ROUTING = { directory: "src/routes", pages: "files" } as const;
/** A file-pages project as `karst create` starts one: a Router over the route files, and a home page. */
const FILE_PAGES_PROJECT: readonly ProjectFile[] = [
  {
    path: "src/router.ts",
    source:
      'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
      'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
  },
  {
    path: "src/app.tsx",
    source:
      'import { Router } from "./router";\nexport default function App() { return <Router>{(props) => props.children}</Router>; }\n',
  },
  {
    path: "src/routes/index.tsx",
    source: "export default function Home() { return <main>BLANK</main>; }\n",
  },
];
type Applied = Extract<ProgramTemplateFillSetAppliedV1, { kind: "applied" }>;

/** A routed project: one static page per path, in table order. */
function routedProject(paths: readonly string[]): ProjectFile[] {
  const pages = paths.map(
    (_, index) => `export function Page${index}() { return <main><h1>Page ${index}</h1></main>; }`,
  );
  return [
    {
      path: "src/app.tsx",
      source:
        `import { createRouter } from "@solidjs/router";\n${pages.join("\n")}\n` +
        `const Router = createRouter({ routes: [${paths.map((path, index) => `{ path: "${path}", component: Page${index} }`).join(", ")}] });\n` +
        "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
    },
    PROJECT_SCHEMA,
  ];
}

const normalizeProject = (source: readonly ProjectFile[]) =>
  normalizeProjectSourcesForDerive(
    source.filter((file) => isCanonicalProjectModulePath(file.path)),
    {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    },
  );

/** The semantic facts a clean project observation carries (route rows and components among them). */
async function semanticOf(
  files: readonly ProjectFile[],
  normalize: typeof normalizeProject = normalizeProject,
): Promise<SourceFactsV1> {
  const sources = files.filter((file) => isCanonicalProjectModulePath(file.path));
  const norm = await normalize(sources);
  const roster = authoredSiteRoster({
    revision: 1,
    head: (PROJECT_SNAPSHOT as unknown as { head: never }).head,
    rows: deriveAuthenticatedAuthoredSiteRows(norm),
  });
  return createSourceFactsV1({
    roster,
    norm,
  });
}

function projectHarness(
  files: readonly ProjectFile[],
  resolved: Awaited<ReturnType<NonNullable<ClassifierControllerOptions["resolveTarget"]>>> = {
    outcome: "none-fits",
    decidedBy: "no-candidates",
    matches: [],
    noneFits: null,
    offered: 0,
  },
  semantic?: SourceFactsV1,
) {
  const acceptedNorm = normalizeProject(files);
  const filler = registeringFillRecords(
    createProjectTemplateFillerV1({
      templates: {
        library: libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      },
      currentSnapshot: () => PROJECT_SNAPSHOT,
      normalize: normalizeProject,
      acceptedNormProject: async () => ({ kind: "available", project: await acceptedNorm }),
      history: {
        readCatalogRecords: readFixtureCatalogRecords,
        readHistoryPage: () => Promise.reject(new Error("no accepted history")),
        loadAcceptedRevision: async () =>
          ({
            kind: "loaded",
            value: { admissionConfiguration: ADMISSION },
            material: {
              source: {
                files: files.map((file) => ({ path: file.path, bytes: UTF8.encode(file.source) })),
              },
            },
          }) as never,
      },
    }),
  );
  cleanup.push(() => filler.close());
  const project = { kind: "project" as const };
  const observed: SourceTargetToolObservationV1 = {
    target: project,
    basis: PROJECT_BASIS,
    draftBasis: PROJECT_BASIS,
    draft: { generation: 0, dirty: false, invalidated: false },
    files,
    acceptedFiles: files,
    ...(semantic === undefined ? {} : { semantic }),
  };
  const submitted: unknown[] = [];
  const applied: Applied[] = [];
  let resolves = 0;
  const host: SourceTargetToolHostV1 = {
    observe: async () => observed,
    recover: async () => null,
    async mutate(_target, request) {
      submitted.push(request.templateFills);
      const result = await filler.applySet({
        kind: "project",
        snapshot: PROJECT_SNAPSHOT,
        fills: request.templateFills as never,
      });
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      applied.push(result);
      return {
        revision: 1,
        target: project,
        basis: PROJECT_BASIS,
        savedBasis: PROJECT_BASIS,
        status: "saved",
        draft: observed.draft,
        diagnostics: [],
        templates: result.fills.map(templateOutcome),
      } as SourceTargetResultV1;
    },
  };
  const controller = (
    classifier: ReturnType<typeof scriptedClassifier>,
    extra: Partial<ClassifierControllerOptions> = {},
  ) =>
    createClassifierController({
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      client: classifier.client,
      host: () => classifierHost(host),
      catalog: projectClassifierCatalog(() => filler),
      spellCheck: async () => false,
      resolveTarget: async () => {
        resolves += 1;
        return resolved;
      },
      ...extra,
    });
  const source = (path: string) => applied.at(-1)!.files.find((file) => file.path === path)!.source;
  return { controller, filler, submitted, applied, source, resolves: () => resolves };
}

const projectTurn = (message: string, extra: Partial<ClassifierTurnInput> = {}) =>
  turn(message, { target: { kind: "project" }, ...extra });
/** Every question sent this turn. */
const sent = (classifier: ReturnType<typeof scriptedClassifier>) =>
  classifier.requests.flatMap((request) => Object.values(request.questions));

const SHELL_MESSAGE =
  'an app shell titled "Acme" with the reports page and the settings page as "Preferences"';
const SHELL_SCRIPT: Script = {
  members: ["AppShell"],
  rules: [
    { q: /AppShellNav as navigation: Text shown at the top of the navigation/u, pick: '"Acme"' },
    { q: /Does the request ask for a link to the page \/reports /u, pick: true },
    { q: /Does the request ask for a link to the page \/settings /u, pick: true },
    { q: /label for \/settings /u, pick: '"Preferences"' },
  ],
};

describe("AppShell navigation", () => {
  it("asks links and labels in one request and fills the chosen links in table order", async () => {
    const h = projectHarness(routedProject(["/", "/reports", "/settings"]));
    const classifier = scriptedClassifier(SHELL_SCRIPT);
    const outcome = await h.controller(classifier).run(projectTurn(SHELL_MESSAGE));
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    recorded(outcome);
    // Title, the optional account and layout slots, then per page its membership and label: 3 + 2n
    // questions in one request.
    const items = classifier.requests.filter((request) =>
      Object.values(request.questions).some((question) =>
        /link to the page/u.test(question.instructions),
      ),
    );
    expect(items).toHaveLength(1);
    expect(Object.keys(items[0]!.questions)).toHaveLength(3 + 2 * 3);
    expect(
      Object.values(items[0]!.questions).some((question) =>
        /AppShellNav as navigation: .*UserMenu/u.test(question.instructions),
      ),
    ).toBe(true);
    expect(
      Object.values(items[0]!.questions).some((question) =>
        /AppShellNav as navigation: Where the navigation sits/u.test(question.instructions),
      ),
    ).toBe(true);
    // A layout needs no placement question.
    expect(h.resolves()).toBe(0);
    expect(
      sent(classifier).some((question) => /Which resolved route/u.test(question.instructions)),
    ).toBe(false);
    expect(h.submitted).toEqual([
      [
        expect.objectContaining({
          template: { library: "AppShell" },
          placement: { kind: "route", path: "src/app-shell.tsx" },
        }),
      ],
    ]);
    expect(h.source("src/app-shell.tsx")).toContain('title="Acme"');
    expect(h.source("src/app-shell.tsx")).toContain(
      'items={[{ label: "Reports", href: "/reports" }, { label: "Preferences", href: "/settings" }]}',
    );
  }, 120_000);

  it("asks a seventeen-page shell across several requests, none over the question limit", async () => {
    const pages = [
      "/",
      "/reports",
      "/settings",
      ...Array.from({ length: 14 }, (_, index) => `/page-${index + 1}`),
    ];
    const h = projectHarness(routedProject(pages));
    const classifier = scriptedClassifier(SHELL_SCRIPT);
    const outcome = await h.controller(classifier).run(projectTurn(SHELL_MESSAGE));
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    recorded(outcome);
    // 3 + 2 * 17 = 37 navigation questions: two requests of the same state.
    const shellRequests = classifier.requests.filter((request) =>
      Object.values(request.questions).some((question) =>
        /AppShellNav as navigation/u.test(question.instructions),
      ),
    );
    expect(shellRequests.map((request) => Object.keys(request.questions).length)).toEqual([32, 5]);
    expect(shellRequests[1]!.state).toEqual(shellRequests[0]!.state);
    expect(
      (outcome.trace as Record<string, any>).requests.map(
        (row: { purpose: string }) => row.purpose,
      ),
    ).toEqual(expect.arrayContaining(["classifier-round-1-items-1", "classifier-round-1-items-2"]));
    expect(
      classifier.requests.every(
        (request) =>
          Object.keys(request.questions).length <= CLASSIFIER_CONFIGURATION.maxQuestionsPerRequest,
      ),
    ).toBe(true);
    expect((outcome.trace as Record<string, any>).questionCount).toBe(
      classifier.requests.reduce((sum, request) => sum + Object.keys(request.questions).length, 0),
    );
    expect(h.source("src/app-shell.tsx")).toContain(
      'items={[{ label: "Reports", href: "/reports" }, { label: "Preferences", href: "/settings" }]}',
    );
  }, 120_000);

  it("splits a three-collection project's membership across requests, the request kind first", async () => {
    const files = routedProject(["/"]);
    files[1] = {
      path: "src/schema.ts",
      source: `import { collection } from "karst/db";
export const Projects = collection("projects", { title: { type: "text", required: true } });
export const Tasks = collection("tasks", { label: { type: "text", required: true } });
export const Notes = collection("notes", { body: { type: "text", required: true } });
`,
    };
    const h = projectHarness(files);
    const classifier = scriptedClassifier({ members: ["CollectionPage of tasks"] });
    const outcome = await h.controller(classifier).run(projectTurn("a tasks page"));
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    const membership = classifier.requests.filter((request) =>
      Object.values(request.questions).some(
        (question) => question.type === "noul" && /building block/u.test(question.instructions),
      ),
    );
    expect(membership.length).toBeGreaterThanOrEqual(2);
    expect(
      (outcome.trace as Record<string, any>).requests
        .slice(0, membership.length)
        .map((row: { purpose: string }) => row.purpose),
    ).toEqual(membership.map((_, index) => `classifier-round-1-membership-${index + 1}`));
    expect(
      Object.values(membership[0]!.questions)
        .slice(0, 2)
        .map((question) => question.instructions),
    ).toEqual([
      "What is the latest message doing?",
      expect.stringContaining("building_blocks can do"),
    ]);
    expect(
      classifier.requests.every(
        (request) =>
          Object.keys(request.questions).length <= CLASSIFIER_CONFIGURATION.maxQuestionsPerRequest,
      ),
    ).toBe(true);
    expect(h.source("src/app.tsx")).toContain('path: "/tasks"');
  }, 120_000);

  it("a later page goes under the shell and adds its link without a question", async () => {
    const first = projectHarness(routedProject(["/", "/reports"]));
    expect(
      (await first.controller(scriptedClassifier(SHELL_SCRIPT)).run(projectTurn(SHELL_MESSAGE)))
        .next,
    ).toEqual({ kind: "done" });
    const shelled = first.applied[0]!.files.map(({ path, source }) => ({ path, source }));
    const h = projectHarness(shelled);
    const classifier = scriptedClassifier({ members: ["CollectionPage of projects"] });
    const outcome = await h.controller(classifier).run(projectTurn("a projects page"));
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    // Round 1 still offers AppShell speculatively, but no link or label is asked.
    expect(
      sent(classifier).some((question) =>
        /link to the page|label for \//u.test(question.instructions),
      ),
    ).toBe(false);
    expect(h.source("src/app.tsx")).toMatch(
      /createRouter\(\{ routes: \[\{ component: AppShell, children: \[.*\{ path: "\/projects", component: \w+, info: \{ list: "projects" \} \}\] \}\] \}\)/u,
    );
    expect(h.source("src/app-shell.tsx")).toContain(
      'items={[{ label: "Reports", href: "/reports" }, { label: "Projects", href: "/projects" }]}',
    );
  }, 120_000);

  it("fills a shell and a page in one request, the page alone taking the resolved parent", async () => {
    const h = projectHarness(routedProject(["/", "/reports"]));
    const classifier = scriptedClassifier({
      ...SHELL_SCRIPT,
      members: ["AppShell", "CollectionPage of projects"],
    });
    const outcome = await h
      .controller(classifier)
      .run(projectTurn(`${SHELL_MESSAGE} and a projects page`));
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    expect(h.resolves()).toBe(1);
    expect(h.source("src/app.tsx")).toMatch(
      /createRouter\(\{ routes: \[\{ component: AppShell, children: \[\{ path: "\/", component: Page0 \}, \{ path: "\/reports", component: Page1 \}, \{ path: "\/projects", component: \w+, info: \{ list: "projects" \} \}\] \}\] \}\)/u,
    );
    expect(h.source("src/app-shell.tsx")).toContain(
      '{ label: "Reports", href: "/reports" }, { label: "Projects", href: "/projects" }]}',
    );
    // A parent resolved for the page is never given to the layout: the page nests under it inside the shell.
    const parent = { kind: "route", path: "src/app.tsx", fullPath: "/docs" };
    const placed = projectHarness(
      [
        {
          path: "src/app.tsx",
          source: `import { createRouter } from "@solidjs/router";
export function Home() { return <main><h1>Home</h1></main>; }
export function Docs(props: { readonly children?: unknown }) { return <section>{props.children}</section>; }
export function Intro() { return <main><h1>Intro</h1></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/docs", component: Docs, children: [{ path: "/intro", component: Intro }] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`,
        },
        PROJECT_SCHEMA,
      ],
      {
        outcome: "resolved",
        decidedBy: "classifier",
        noneFits: 0,
        offered: 1,
        matches: [{ kind: "route", address: parent, label: "/docs", probability: 0.9 }],
      } as never,
    );
    const nested = await placed
      .controller(
        scriptedClassifier({
          ...SHELL_SCRIPT,
          members: ["AppShell", "CollectionPage of projects"],
        }),
      )
      .run(projectTurn(`${SHELL_MESSAGE} and a projects page`));
    expect(nested.next, nested.summary).toEqual({ kind: "done" });
    expect(placed.submitted[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          template: { library: "AppShell" },
          placement: { kind: "route", path: "src/app-shell.tsx" },
        }),
        expect.objectContaining({
          template: { library: "CollectionPage" },
          placement: expect.objectContaining({ kind: "route", parent }),
        }),
      ]),
    );
    expect(placed.source("src/app.tsx")).toMatch(
      /\{ component: AppShell, children: \[.*\{ path: "\/docs", component: Docs, children: \[\{ path: "\/intro", component: Intro \}, \{ path: "\/projects", component: \w+, info: \{ list: "projects" \} \}\] \}\] \}/u,
    );
  }, 120_000);
});

describe("Classifier request question limit", () => {
  it("never sends a request over the question limit: round 1 splits on its first dependency", async () => {
    const h = await harness();
    // The full speculative round fits a wide bound; the shipped bound splits on membership. The
    // request token limit is lifted in both runs, so the question limit alone decides.
    const wide = scriptedClassifier(ARCHIVE_SCRIPT, {
      ...CLASSIFIER_CONFIGURATION,
      ...UNBOUNDED_TOKENS,
      maxQuestionsPerRequest: 255,
    });
    expect(purposes(await controllerFor(h, wide).run(turn(MESSAGE)))).toEqual([
      "classifier-round-1",
      "classifier-round-1-items",
      "classifier-review-1",
    ]);
    expect(Object.keys(wide.requests[0]!.questions).length).toBeGreaterThan(
      CLASSIFIER_CONFIGURATION.maxQuestionsPerRequest,
    );
    // The shipped limit of 32 splits it; the option limits hold.
    const classifier = scriptedClassifier(ARCHIVE_SCRIPT, {
      ...CLASSIFIER_CONFIGURATION,
      ...UNBOUNDED_TOKENS,
    });
    const outcome = await controllerFor(h, classifier).run(turn(MESSAGE));
    expect(outcome.next).toEqual({ kind: "done" });
    expect(purposes(outcome)).toEqual([
      "classifier-round-1-membership",
      "classifier-round-1-slots",
      "classifier-round-1-items",
      "classifier-review-1",
    ]);
    expect(
      classifier.requests.every(
        (request) =>
          Object.keys(request.questions).length <= CLASSIFIER_CONFIGURATION.maxQuestionsPerRequest,
      ),
    ).toBe(true);
    expect(
      Object.values(classifier.requests[0]!.questions).some((question) =>
        question.instructions.startsWith("If the request asks for"),
      ),
    ).toBe(false);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// A new generic collection: a project whose accepted source
// moves with each save. The collection and its pages save as one create set.
// Its catalog offers no blueprint, as a program target's, since CRUD replaces the generic Collection.

/**
 * Each saved fill set becomes the accepted source and one history entry. `stub` answers a fill set
 * instead of the filler: a refusal's diagnostics, or the gate's confirmation for a fill set without one.
 */
function savingProjectHarness(
  initial: readonly ProjectFile[],
  stub: (
    fills: readonly SourceTargetTemplateFillRequestV1[],
    confirmed: boolean,
  ) =>
    | { readonly refused: SourceTargetResultV1["diagnostics"] }
    | { readonly confirm: { readonly assessmentId: string; readonly reasons: readonly string[] } }
    | undefined = () => undefined,
  /** The project's `routing`: file pages. */
  routing?: { readonly directory: string; readonly pages: "files" },
) {
  let files = [...initial];
  const normalize = (source: readonly ProjectFile[]) =>
    routing === undefined
      ? normalizeProject(source)
      : normalizeProjectSourcesForDerive(
          source.filter((file) => isCanonicalProjectModulePath(file.path)),
          {
            catalogRecords: FIXTURE_CATALOG_RECORDS,
            authorImportableMembership: acceptedSourceAuthorImportableMembership(),
            nodeBuiltinImports: "admitted",
            routing,
          },
        );
  let snapshot = PROJECT_SNAPSHOT;
  const filler = registeringFillRecords(
    createProjectTemplateFillerV1({
      templates: {
        library: libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      },
      currentSnapshot: () => snapshot,
      normalize,
      acceptedNormProject: async () => ({
        kind: "available",
        project: await normalize(files),
      }),
      history: {
        readCatalogRecords: readFixtureCatalogRecords,
        readHistoryPage: () => Promise.reject(new Error("no accepted history")),
        loadAcceptedRevision: async () =>
          ({
            kind: "loaded",
            value: {
              admissionConfiguration: {
                ...ADMISSION,
                ...(routing === undefined ? {} : { routing }),
              },
            },
            material: {
              source: {
                files: files.map((file) => ({ path: file.path, bytes: UTF8.encode(file.source) })),
              },
            },
          }) as never,
      },
    }),
  );
  cleanup.push(() => filler.close());
  const project = { kind: "project" as const };
  const draft = { generation: 0, dirty: false, invalidated: false };
  const basis = () => ({ kind: "project", snapshot }) as unknown as SourceTargetBasisV1;
  const submitted: SourceTargetTemplateFillRequestV1[][] = [];
  const saves: Applied[] = [];
  const host: SourceTargetToolHostV1 = {
    observe: async () => ({
      target: project,
      basis: basis(),
      draftBasis: basis(),
      draft,
      files,
      acceptedFiles: files,
    }),
    recover: async () => null,
    async mutate(_target, request) {
      const fills = request.templateFills as readonly SourceTargetTemplateFillRequestV1[];
      submitted.push([...fills]);
      const stubbed = stub(fills, request.confirmation !== undefined);
      if (stubbed !== undefined && "confirm" in stubbed) {
        return {
          revision: 1,
          target: project,
          basis: basis(),
          savedBasis: basis(),
          status: "confirmation-required",
          draft,
          diagnostics: [],
          confirmation: { ...stubbed.confirm, operationId: request.context.invocationId },
        } as unknown as SourceTargetResultV1;
      }
      // The source target places a new module as a named module export (`templatePlacement`).
      const placed = fills.map((fill) =>
        fill.placement.kind === "new-module"
          ? { ...fill, placement: { kind: "module", path: fill.placement.path, export: "named" } }
          : fill,
      );
      const result =
        stubbed === undefined
          ? await filler.applySet({ kind: "project", snapshot, fills: placed as never })
          : { kind: "refused" as const, diagnostics: stubbed.refused };
      if (result.kind !== "applied") {
        return {
          revision: 1,
          target: project,
          basis: basis(),
          savedBasis: basis(),
          status: "refused",
          draft,
          diagnostics: "diagnostics" in result ? result.diagnostics : [],
        } as unknown as SourceTargetResultV1;
      }
      saves.push(result);
      files = result.files.map(({ path, source }) => ({ path, source }));
      const revision = snapshot.revision + 1;
      const id = revision.toString(16).padStart(32, "0");
      snapshot = {
        ...snapshot,
        revision,
        accepted: { acceptedRevisionId: `apr2_b3:${id}`, acceptedRecordId: `aprr3_b3:${id}` },
      } as unknown as ProjectSnapshotV3;
      return {
        revision: 1,
        target: project,
        basis: basis(),
        savedBasis: basis(),
        status: "saved",
        draft,
        diagnostics: [],
        templates: result.fills.map(templateOutcome),
      } as SourceTargetResultV1;
    },
  };
  const controller = (
    classifier: ReturnType<typeof scriptedClassifier>,
    wrapCatalog: (open: ClassifierCatalogOpener) => ClassifierCatalogOpener = (open) => open,
  ) =>
    createClassifierController({
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      client: classifier.client,
      host: () => classifierHost(host),
      catalog: wrapCatalog(withoutBlueprints(projectClassifierCatalog(() => filler))),
      spellCheck: async () => false,
      resolveTarget: async () => ({
        outcome: "none-fits",
        decidedBy: "no-candidates",
        matches: [],
        noneFits: null,
        offered: 0,
      }),
    });
  const source = (path: string) => files.find((file) => file.path === path)?.source;
  return { controller, submitted, saves, source, host };
}

function withoutBlueprints(open: ClassifierCatalogOpener): ClassifierCatalogOpener {
  return async (input) => {
    const port = await open(input);
    if ("refused" in port) return port;
    const { blueprints: _blueprints, readBlueprint: _readBlueprint, ...rest } = port;
    return rest;
  };
}

const SHELL_FILL: SourceTargetTemplateFillRequestV1 = {
  template: { library: "AppShell" },
  fills: {
    navigation: {
      kind: "child-template",
      template: { library: "AppShellNav" },
      fills: { title: { kind: "literal", value: "Acme" } },
    },
  },
  placement: { kind: "route", path: "src/app-shell.tsx" },
};
const NOTES_MESSAGE = "a notes collection with title, due date and status, and a page listing them";
/** The classifier's answers about the new collection: three fields, a list page as a table, ascending; title and detail once asked. */
const NOTES_SCRIPT: Script = {
  members: ["Collection"],
  rules: [
    {
      q: /which phrase of the request names the kind of record the collection stores/u,
      pick: '"notes"',
    },
    { q: /does it ask for a field called "(?:title|due date|status)"/u, pick: true },
    { q: /with a field "title" \(title\): which kind/u, pick: "text" },
    { q: /with a field "due date" \(dueDate\): which kind/u, pick: "date" },
    { q: /with a field "status" \(status\): which kind/u, pick: "enum" },
    { q: /new collection: which page for it/u, pick: "collection" },
    { q: /new collection with a page listing its records: Show the records/u, pick: "table" },
    { q: /new collection with a page listing its records: True sorts/u, pick: "false" },
    {
      q: /new collection with the fields .*: The field shown as each record's title/u,
      pick: /the field title/u,
    },
    {
      q: /new collection with the fields .*: The field shown as each record's detail/u,
      pick: /the field dueDate/u,
    },
  ],
};
/** A notes collection with only a title field, and `page`. */
const titleOnly = (page: string): Script => ({
  members: ["Collection"],
  rules: [
    {
      q: /which phrase of the request names the kind of record the collection stores/u,
      pick: '"notes"',
    },
    { q: /does it ask for a field called "title"/u, pick: true },
    { q: /with a field "title" \(title\): which kind/u, pick: "text" },
    { q: /new collection: which page for it/u, pick: page },
    { q: /new collection with a page listing its records: Show the records/u, pick: "cards" },
    { q: /new collection with a page listing its records: True sorts/u, pick: "true" },
    {
      q: /new collection with the fields .*: The field shown as each record's (?:title|detail)/u,
      pick: /the field title/u,
    },
  ],
});
const projectReply = (
  asked: ClassifierTurnOutcome,
  message: string,
  key?: string | ClassifierAnswerV1,
) => reply(asked, message, key, { target: { kind: "project" } });
const stateOf = (outcome: ClassifierTurnOutcome) => outcome.pending!.state as Record<string, any>;
/** A confirm question's summary (the new collection's review). */
const summaryOf = (outcome: ClassifierTurnOutcome) => {
  const form = outcome.pending!.form;
  if (form.kind !== "confirm") throw new Error(`a ${form.kind} form has no summary`);
  return form.summary;
};
/** An input form's prefilled values. */
const valuesOf = (outcome: ClassifierTurnOutcome): Record<string, any> => {
  const form = outcome.pending!.form;
  if (form.kind !== "input") throw new Error(`a ${form.kind} form has no values`);
  return form.values as Record<string, any>;
};
/** A form answer as the host admits it: its check finds no issue. */
const submitted = (asked: ClassifierTurnOutcome, value: unknown) => {
  expect(checkClassifierFormValue(asked.pending!, value as JsonValue)).toEqual([]);
  return projectReply(asked, "Submitted the form", { value: value as JsonValue });
};
const takenName = (name: string) =>
  [
    {
      code: "KST_COLLECTION_DECLARATIONS_INVALID",
      fault: "user",
      message: `The collection ${name} already exists`,
      repair: {
        id: "fix-collection-decl",
        params: { reason: "duplicate-collection", collection: name },
      },
    },
  ] as never;
/** The catalog as a later read sees it with the collection `name` added to the accepted collections a field may link to. */
const withCollection =
  (name: string) =>
  (open: ClassifierCatalogOpener): ClassifierCatalogOpener =>
  async (input) => {
    const port = await open(input);
    if ("refused" in port) return port;
    return {
      ...port,
      async read(template, fills, at) {
        const views = await port.read(template, fills, at);
        return "refused" in views
          ? views
          : views.map((view) =>
              view.from !== "collection-fields"
                ? view
                : {
                    ...view,
                    candidates: [
                      ...(view.candidates ?? []),
                      { ...view.candidates![0]!, value: name },
                    ],
                  },
            );
      },
    };
  };

describe("a new generic collection and its page", () => {
  async function shelled() {
    const h = savingProjectHarness(routedProject(["/"]));
    const shell = await h.host.mutate({ kind: "project" }, {
      templateFills: [SHELL_FILL],
    } as never);
    expect(shell.status).toBe("saved");
    return h;
  }

  it("takes three answers when the classifier's guesses are right: the fields form, the pages form, then the review saves the collection and its page", async () => {
    const h = await shelled();
    const first = scriptedClassifier(NOTES_SCRIPT);
    const named = await h.controller(first).run(projectTurn(NOTES_MESSAGE));
    expect(named.next, named.summary).toEqual({ kind: "pending" });
    recorded(named);
    expect(named.pending).toMatchObject({
      question: "Name the new collection and its fields",
      form: {
        kind: "input",
        step: "fields",
        values: {
          name: "notes",
          fields: [
            { name: "title", kind: "text" },
            { name: "dueDate", kind: "date" },
            { name: "status", kind: "enum", values: [] },
          ],
        },
      },
      state: {
        kind: "collection",
        step: "fields",
        existing: ["projects"],
        plan: { page: "collection", fieldsDone: false },
      },
    });
    // The relationship kinds come from the accepted collections.
    const kind = sent(first).find((question) =>
      /with a field "title" \(title\): which kind/u.test(question.instructions),
    )!;
    expect(kind.criteria).toMatchObject({
      l0: "A link to one record of the existing collection projects",
    });
    expect(
      (named.pending!.form as Extract<ClassifierFormV1, { kind: "input" }>).optionLabels,
    ).toContainEqual({ path: "fields.*.kind", option: "link:projects", label: "link to projects" });
    // Its questions follow round 1, split by the request limits.
    expect(purposes(named)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^classifier-collection(?:-\d+)?$/u)]),
    );
    expect(
      first.requests.every(
        (request) =>
          Object.keys(request.questions).length <= CLASSIFIER_CONFIGURATION.maxQuestionsPerRequest,
      ),
    ).toBe(true);
    // The list field's values are the user's: the prefill alone does not pass.
    expect(checkClassifierFormValue(named.pending!, valuesOf(named) as JsonValue)).toEqual([
      { path: ["fields", 2, "values"], expected: "at least one value for a list of values" },
    ]);

    // Answer 1: the fields, with a typed name normalized. The classifier's layout runs before the pages form.
    const fields = valuesOf(named);
    const layout = scriptedClassifier(NOTES_SCRIPT);
    const pages = await h.controller(layout).run(
      submitted(named, {
        name: "My Notes",
        fields: [
          fields.fields[0],
          fields.fields[1],
          { name: "status", kind: "enum", values: ["open", "done"] },
        ],
      }),
    );
    recorded(pages);
    expect(purposes(pages)).toEqual(["classifier-collection-layout"]);
    expect(pages.pending).toMatchObject({
      question: "Choose the page of myNotes",
      form: {
        kind: "input",
        step: "pages",
        values: {
          page: "collection",
          presentation: "table",
          sort: "ascending",
          title: "title",
          detail: "dueDate",
        },
      },
      state: {
        step: "pages",
        plan: {
          name: "myNotes",
          fields: [
            { name: "title" },
            { name: "dueDate" },
            { name: "status", values: ["open", "done"] },
          ],
        },
      },
    });

    // Answer 2: the pages form as prefilled.
    const review = await h
      .controller(scriptedClassifier(NOTES_SCRIPT))
      .run(submitted(pages, valuesOf(pages)));
    recorded(review);
    expect(purposes(review)).toEqual([]);
    expect(review.pending).toMatchObject({
      question: "Review the new collection myNotes",
      form: {
        kind: "confirm",
        approve: "Approve",
        reject: "Reject",
        summary:
          "Create the collection myNotes with title (text), dueDate (date), status (list of values: open, done), " +
          "and a list page at /my-notes (title title, detail dueDate, table, ascending)? They are saved together.",
      },
      state: {
        kind: "approval",
        operation: "collection-and-page",
        fills: [
          {
            template: { library: "Collection" },
            placement: { kind: "new-module", path: "src/server/my-notes.ts" },
          },
          {
            template: { library: "CollectionPage" },
            placement: { kind: "route", path: "src/my-notes-collection-page.tsx" },
          },
        ],
      },
    });
    expect(stateOf(review).confirmation).toBeUndefined();
    expect(h.saves).toHaveLength(1);

    // Answer 3: Approve. The collection and its page save as one create set; the page is formed
    // against the schema the collection adds. No Accept question.
    const stageOne: number[] = [];
    const measured = channel(INSTALLED_MEASUREMENT_CHANNEL_NAME);
    const observe = (row: unknown) => {
      const event = row as { kind?: unknown; elapsedMs?: unknown };
      if (event.kind === "template-candidate-schema" && typeof event.elapsedMs === "number")
        stageOne.push(event.elapsedMs);
    };
    measured.subscribe(observe);
    let saved: ClassifierTurnOutcome;
    try {
      saved = await h
        .controller(scriptedClassifier(NOTES_SCRIPT))
        .run(projectReply(review, "Approve", "approve"));
    } finally {
      measured.unsubscribe(observe);
    }
    // This records the candidate-schema stage (stage 1: the collection placed in memory and its schema derived).
    console.info(
      `[BP-B1] stage 1 (candidate schema) of the classifier collection-and-page save: ${stageOne.map((ms) => `${ms.toFixed(1)} ms`).join(", ")}`,
    );
    expect(stageOne).toHaveLength(1);
    recorded(saved);
    expect(saved).toMatchObject({
      next: { kind: "done" },
      summary: expect.stringMatching(
        /^Created the collection myNotes and its page \(MyNotes, MyNotesCollectionPage\)\./u,
      ),
    });
    expect(saved.pending).toBeUndefined();
    expect(h.saves).toHaveLength(2);
    expect(h.submitted.at(-1)!.map((fill) => fill.template)).toEqual([
      { library: "Collection" },
      { library: "CollectionPage" },
    ]);
    expect(h.submitted.at(-1)![1]!.fills.list).toMatchObject({
      fills: {
        titleField: { kind: "field-path", path: ["title"] },
        detailField: { kind: "field-path", path: ["dueDate"] },
      },
    });
    expect(h.source("src/server/my-notes.ts")).toContain('collection("myNotes", {');
    expect(h.source("src/server/my-notes.ts")).toMatch(
      /status: \{ type: "enum", values: \["open", "done"\] \}/u,
    );
    expect(h.source("src/app.tsx")).toContain('path: "/my-notes"');
    // The list page's link reads as its heading, the collection's plural label.
    expect(h.source("src/app-shell.tsx")).toContain('{ label: "My notes", href: "/my-notes" }');
  }, 240_000);

  it("under file pages places the list and the record page in their route files, as the fill derives them", async () => {
    const h = savingProjectHarness(
      [...FILE_PAGES_PROJECT, PROJECT_SCHEMA],
      undefined,
      FILE_ROUTING,
    );
    const named = await h
      .controller(scriptedClassifier(NOTES_SCRIPT))
      .run(projectTurn(NOTES_MESSAGE));
    expect(named.next, named.summary).toEqual({ kind: "pending" });
    const fields = valuesOf(named).fields;
    const pages = await h.controller(scriptedClassifier(NOTES_SCRIPT)).run(
      submitted(named, {
        name: "My Notes",
        fields: [fields[0], fields[1], { name: "status", kind: "enum", values: ["open", "done"] }],
      }),
    );
    const review = await h
      .controller(scriptedClassifier(NOTES_SCRIPT))
      .run(submitted(pages, { ...valuesOf(pages), page: "both" }));
    expect(stateOf(review).fills).toMatchObject([
      { placement: { kind: "new-module", path: "src/server/my-notes.ts" } },
      {
        template: { library: "CollectionPage" },
        placement: { kind: "route", path: "src/routes/my-notes/index.tsx" },
      },
      {
        template: { library: "RecordPage" },
        placement: { kind: "route", path: "src/routes/my-notes/[id].tsx" },
      },
    ]);
    const saved = await h
      .controller(scriptedClassifier(NOTES_SCRIPT))
      .run(projectReply(review, "Approve", "approve"));
    expect(saved.next, saved.summary).toEqual({ kind: "done" });
    expect(h.source("src/routes/my-notes/index.tsx")).toMatch(
      /export const route = \{ info: \{ list: "myNotes" \} \};[\s\S]*export default function MyNotesCollectionPage/u,
    );
    expect(h.source("src/routes/my-notes/[id].tsx")).toMatch(
      /export const route = \{ info: \{ record: "myNotes" \} \}/u,
    );
  }, 240_000);

  it("a page of an existing collection is placed in a new module, and under file pages in its route file", async () => {
    const message = "a projects page";
    const script: Script = { members: ["CollectionPage of projects"] };
    const routed = savingProjectHarness(routedProject(["/"]));
    const outcome = await routed.controller(scriptedClassifier(script)).run(projectTurn(message));
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    expect(routed.submitted[0]).toMatchObject([
      { placement: { kind: "route", path: "src/projects-collection-page.tsx" } },
    ]);
    const files = savingProjectHarness(
      [...FILE_PAGES_PROJECT, PROJECT_SCHEMA],
      undefined,
      FILE_ROUTING,
    );
    const filed = await files.controller(scriptedClassifier(script)).run(projectTurn(message));
    expect(filed.next, filed.summary).toEqual({ kind: "done" });
    expect(files.submitted[0]).toMatchObject([
      { placement: { kind: "route", path: "src/routes/projects/index.tsx" } },
    ]);
    expect(files.source("src/routes/projects/index.tsx")).toMatch(/export default function/u);
  }, 240_000);

  it("a page's list offers only the list templates that fit the collection: RecordKanban needs an enum field", async () => {
    const listQuestion =
      /CollectionPage of projects: The RecordList, .* Which one does the request ask for\?/u;
    const listOptions = (classifier: ReturnType<typeof scriptedClassifier>) =>
      sent(classifier)
        .filter((question) => listQuestion.test(question.instructions))
        .map((question) => Object.values(question.criteria!).map((text) => text?.split(":")[0]));
    // Without an enum field a board has no columns: the list question offers RecordList alone.
    const plain = projectHarness(routedProject(["/"]));
    const offered = scriptedClassifier({ members: ["CollectionPage of projects"] });
    expect((await plain.controller(offered).run(projectTurn("a projects page"))).next).toEqual({
      kind: "done",
    });
    expect(listOptions(offered)).toEqual([["RecordList"]]);
    // With one, both fit, and a chosen RecordKanban is saved as the page's list.
    const files = routedProject(["/"]);
    files[1] = {
      path: "src/schema.ts",
      source:
        'import { collection } from "karst/db";\nexport const Projects = collection("projects", { title: { type: "text", required: true }, status: { type: "enum", values: ["todo", "doing", "done"], required: true } });\n',
    };
    const h = projectHarness(files);
    const classifier = scriptedClassifier({
      members: ["CollectionPage of projects"],
      rules: [{ q: listQuestion, pick: /^RecordKanban/u }],
    });
    const outcome = await h.controller(classifier).run(projectTurn("a projects board"));
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    expect(listOptions(classifier)).toEqual([["RecordKanban", "RecordList"]]);
    expect(h.submitted[0]).toMatchObject([
      {
        template: { library: "CollectionPage" },
        fills: { list: { kind: "child-template", template: { library: "RecordKanban" } } },
      },
    ]);
  }, 240_000);

  it("drops a page building block chosen beside it, refuses a link for a name ending in Id, and a link field as the detail field fills its stored key", async () => {
    const h = savingProjectHarness(routedProject(["/"]));
    // The classifier chooses the new collection and the existing CollectionPage: the new collection asks for its own page.
    const script: Script = {
      members: ["Collection", "CollectionPage of projects"],
      rules: [
        {
          q: /which phrase of the request names the kind of record the collection stores/u,
          pick: '"notes"',
        },
        { q: /does it ask for a field called "(?:title|project)"/u, pick: true },
        { q: /with a field "title" \(title\): which kind/u, pick: "text" },
        {
          q: /with a field "project" \(project\): which kind/u,
          pick: /existing collection projects/u,
        },
        { q: /new collection: which page for it/u, pick: "collection" },
        { q: /new collection with a page listing its records: Show the records/u, pick: "table" },
        { q: /new collection with a page listing its records: True sorts/u, pick: "false" },
        {
          q: /new collection with the fields .*: The field shown as each record's title/u,
          pick: /the field title/u,
        },
        {
          q: /new collection with the fields .*: The field shown as each record's detail/u,
          pick: /the field project/u,
        },
      ],
    };
    const named = await h
      .controller(scriptedClassifier(script))
      .run(projectTurn("a notes collection with a title and a project, and a page listing them"));
    expect(named.next, named.summary).toEqual({ kind: "pending" });
    recorded(named);
    expect(named.trace).toMatchObject({
      selected: [idOf(named.trace as Record<string, any>, "Collection")],
    });
    expect(valuesOf(named)).toEqual({
      name: "notes",
      fields: [
        { name: "title", kind: "text" },
        { name: "project", kind: "link:projects" },
      ],
    });
    // A field named "project id" is stored as projectId: it cannot also link.
    expect(
      checkClassifierFormValue(named.pending!, {
        name: "notes",
        fields: [
          { name: "title", kind: "text" },
          { name: "project id", kind: "link:projects" },
        ],
      }),
    ).toEqual([
      {
        path: ["fields", 1, "kind"],
        expected: "a kind other than a link: a field name ending in Id cannot link",
      },
    ]);
    const pages = await h
      .controller(scriptedClassifier(script))
      .run(submitted(named, valuesOf(named)));
    const review = await h
      .controller(scriptedClassifier(script))
      .run(submitted(pages, valuesOf(pages)));
    expect(summaryOf(review)).toContain("(title title, detail project, table, ascending)");
    const saved = await h
      .controller(scriptedClassifier(script))
      .run(projectReply(review, "Approve", "approve"));
    expect(saved).toMatchObject({
      next: { kind: "done" },
      summary: expect.stringMatching(/^Created the collection notes and its page \(Notes, /u),
    });
    expect(h.submitted.at(-1)![1]!.fills.list).toMatchObject({
      fills: {
        titleField: { kind: "field-path", path: ["title"] },
        detailField: { kind: "field-path", path: ["projectId"] },
      },
    });
    expect(h.saves).toHaveLength(1);
  }, 240_000);

  it("refuses a taken name at submit; a name taken at save re-shows the fields form once; a refused page saves nothing, not even the collection", async () => {
    let refusePage = true;
    const named = (fills: readonly SourceTargetTemplateFillRequestV1[]) =>
      (fills[0]?.fills.name as { readonly value?: unknown } | undefined)?.value;
    const h = savingProjectHarness(routedProject(["/"]), (fills) => {
      // memos is created elsewhere after the form was asked; the page of the renamed collection is refused once.
      if (named(fills) === "memos") return { refused: takenName("memos") };
      if (!refusePage || named(fills) !== "notes") return undefined;
      refusePage = false;
      return {
        refused: [
          {
            code: "KST_SOURCE_OPERATION_INAPPLICABLE",
            fault: "user",
            message: "The page route collides",
            repair: { id: "fix-source-request", params: { reason: "placement" } },
          },
        ] as never,
      };
    });
    const script = titleOnly("collection");
    const fields = await h
      .controller(scriptedClassifier(script))
      .run(projectTurn("a notes collection with a title, and a page listing them"));
    expect(stateOf(fields)).toMatchObject({
      step: "fields",
      plan: { fields: [{ name: "title", kind: "text" }] },
    });
    // "Projects" names an accepted collection: the check refuses it at submit.
    expect(
      checkClassifierFormValue(fields.pending!, { ...valuesOf(fields), name: "Projects" }),
    ).toEqual([{ path: ["name"], expected: "a new name: projects already exists" }]);
    const pages = await h
      .controller(scriptedClassifier(script))
      .run(submitted(fields, { ...valuesOf(fields), name: "memos" }));
    const review = await h
      .controller(scriptedClassifier(script))
      .run(submitted(pages, valuesOf(pages)));
    expect(stateOf(review)).toMatchObject({
      operation: "collection-and-page",
      collection: { plan: { name: "memos" } },
    });
    const taken = await h
      .controller(scriptedClassifier(script))
      .run(projectReply(review, "Approve", "approve"));
    expect(taken.next, taken.summary).toEqual({ kind: "pending" });
    recorded(taken);
    expect(taken.pending).toMatchObject({
      question: "Name the new collection and its fields",
      note: "memos already exists; choose another name.",
      form: { kind: "input", step: "fields", values: { name: "notes" } },
      state: {
        step: "fields",
        plan: {
          taken: "memos",
          fieldsDone: false,
          layoutAsked: true,
          pagesDone: true,
          titleField: "title",
        },
      },
    });
    expect(checkClassifierFormValue(taken.pending!, { ...valuesOf(taken), name: "Memos" })).toEqual(
      [{ path: ["name"], expected: "a new name: memos already exists" }],
    );
    expect(h.saves).toHaveLength(0);

    // The same fields keep the page choices: the next answer reaches the review, asking the classifier nothing.
    const quiet = scriptedClassifier(script);
    const again = await h.controller(quiet).run(submitted(taken, valuesOf(taken)));
    expect(quiet.requests).toHaveLength(0);
    expect(stateOf(again)).toMatchObject({
      operation: "collection-and-page",
      collection: { plan: { name: "notes", taken: "memos" } },
    });
    // The page is refused: the one create set saves nothing, the collection included. The user-class
    // refusal reaches the user unchanged, with its code and typed repair.
    const failed = await h
      .controller(scriptedClassifier(script))
      .run(projectReply(again, "Approve", "approve"));
    recorded(failed);
    expect(failed).toMatchObject({
      next: {
        kind: "refused",
        diagnostic: {
          code: "KST_SOURCE_OPERATION_INAPPLICABLE",
          fault: "user",
          message: "The page route collides",
          repair: { id: "fix-source-request", params: { reason: "placement" } },
        },
      },
    });
    expect(failed.pending).toBeUndefined();
    expect(h.saves).toHaveLength(0);
    expect(h.source("src/server/notes.ts")).toBeUndefined();
    // Approving the same review again saves the collection and its page in one save.
    const classifier = scriptedClassifier(script);
    const saved = await h.controller(classifier).run(projectReply(again, "Approve", "approve"));
    recorded(saved);
    expect(saved).toMatchObject({
      next: { kind: "done" },
      summary: expect.stringMatching(/^Created the collection notes and its page \(Notes, /u),
    });
    expect(classifier.requests).toHaveLength(0);
    expect(h.saves).toHaveLength(1);
    expect(h.source("src/server/notes.ts")).toContain('collection("notes", {');
    expect(h.source("src/app.tsx")).toContain('path: "/notes"');
  }, 240_000);

  it("a save refused for another KST_COLLECTION_DECLARATIONS_INVALID reason (a link field and its generated Id field) refuses as is, not as a taken name", async () => {
    const h = savingProjectHarness(routedProject(["/"]), () => ({
      refused: [
        {
          code: "KST_COLLECTION_DECLARATIONS_INVALID",
          fault: "user",
          message: "relationship owner collides with generated ownerId",
          repair: {
            id: "fix-collection-decl",
            params: {
              reason: "generated-field-collision",
              collection: "notes",
              field: "owner",
              target: "ownerId",
            },
          },
        },
      ] as never,
    }));
    const script = titleOnly("none");
    const fields = await h
      .controller(scriptedClassifier(script))
      .run(projectTurn("a notes collection with a title"));
    const pages = await h
      .controller(scriptedClassifier(script))
      .run(submitted(fields, valuesOf(fields)));
    const review = await h
      .controller(scriptedClassifier(script))
      .run(submitted(pages, { page: "none" }));
    const refused = await h
      .controller(scriptedClassifier(script))
      .run(projectReply(review, "Approve", "approve"));
    expect(refused.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
        repair: { params: { reason: "generated-field-collision" } },
      },
    });
    expect(refused.pending).toBeUndefined();
    expect(h.saves).toHaveLength(0);
  }, 240_000);

  it("ends a bad value handed straight to the controller as unreadable without asking the classifier (the controller checks again)", async () => {
    const h = savingProjectHarness(routedProject(["/"]));
    const script = titleOnly("collection");
    const fields = await h
      .controller(scriptedClassifier(script))
      .run(projectTurn("a notes collection with a title, and a page listing them"));
    expect(stateOf(fields)).toMatchObject({ kind: "collection", step: "fields" });
    const classifier = scriptedClassifier(script);
    const bad = await h
      .controller(classifier)
      .run(projectReply(fields, "Submitted the form", { value: { name: "", fields: [] } }));
    expect(bad.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "unreadable" } },
      },
    });
    expect(bad.pending).toBeUndefined();
    expect(classifier.requests).toHaveLength(0);
    expect(h.saves).toHaveLength(0);
  }, 240_000);

  it("a collection that appears between the ask and the answer passes the host's check on the old list and refuses on resume as a changed schema", async () => {
    const h = savingProjectHarness(routedProject(["/"]));
    const script = titleOnly("collection");
    const fields = await h
      .controller(scriptedClassifier(script))
      .run(projectTurn("a notes collection with a title, and a page listing them"));
    const answer = { ...valuesOf(fields), name: "people" };
    // The host checks against the collections of the ask, which do not include `people`.
    expect(checkClassifierFormValue(fields.pending!, answer as JsonValue)).toEqual([]);
    const classifier = scriptedClassifier(script);
    const stale = await h
      .controller(classifier, withCollection("people"))
      .run(projectReply(fields, "Submitted the form", { value: answer as JsonValue }));
    expect(stale.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "schema" } },
      },
    });
    expect(classifier.requests).toHaveLength(0);
    expect(h.saves).toHaveLength(0);
  }, 240_000);

  it("a second name taken at save refuses coded, and Cancel drops the collection", async () => {
    const named = (fills: readonly SourceTargetTemplateFillRequestV1[]) =>
      (fills[0]?.fills.name as { readonly value?: unknown } | undefined)?.value;
    const h = savingProjectHarness(routedProject(["/"]), (fills) => {
      const name = named(fills);
      return name === "memos" || name === "jots" ? { refused: takenName(name) } : undefined;
    });
    const script = titleOnly("none");
    const fields = await h
      .controller(scriptedClassifier(script))
      .run(projectTurn("a notes collection with a title"));
    const cancelled = await h
      .controller(scriptedClassifier(script))
      .run(projectReply(fields, "Cancelled the question", { cancel: true }));
    expect(cancelled).toMatchObject({
      next: { kind: "done" },
      summary: "Dropped the question; nothing was built",
    });
    const pages = await h
      .controller(scriptedClassifier(script))
      .run(submitted(fields, { ...valuesOf(fields), name: "memos" }));
    expect(valuesOf(pages)).toEqual({
      page: "none",
      presentation: "cards",
      sort: "descending",
      title: "title",
      detail: "title",
    });
    const review = await h
      .controller(scriptedClassifier(script))
      .run(submitted(pages, { page: "none" }));
    expect(summaryOf(review)).toBe(
      "Create the collection memos with title (text), without a page?",
    );
    const taken = await h
      .controller(scriptedClassifier(script))
      .run(projectReply(review, "Approve", "approve"));
    const again = await h
      .controller(scriptedClassifier(script))
      .run(submitted(taken, { ...valuesOf(taken), name: "jots" }));
    expect(stateOf(again)).toMatchObject({
      collection: { plan: { name: "jots", taken: "memos" } },
    });
    // The save refuses the second taken name: no third ask.
    const refused = await h
      .controller(scriptedClassifier(script))
      .run(projectReply(again, "Approve", "approve"));
    expect(refused.next).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_COLLECTION_DECLARATIONS_INVALID" },
    });
    expect(h.saves).toHaveLength(0);
  }, 240_000);
});

describe("chat edits of an open form", () => {
  /** A typed reply to `asked` on the project, sent with the form's current values when `values` is given. */
  const typed = (
    asked: ClassifierTurnOutcome,
    message: string,
    values?: unknown,
    extra: Partial<ClassifierTurnInput> = {},
  ) =>
    reply(asked, message, undefined, {
      target: { kind: "project" },
      ...(values === undefined
        ? {}
        : { classifierForm: { turnId: "classifier_asked", values: values as JsonValue } }),
      ...extra,
    });
  const ADD_PRIORITY = { q: /Which phrase names the first one it adds/u, pick: '"priority"' };
  async function fieldsForm() {
    const h = savingProjectHarness(routedProject(["/"]));
    const fields = await h
      .controller(scriptedClassifier(NOTES_SCRIPT))
      .run(projectTurn(NOTES_MESSAGE));
    expect(stateOf(fields)).toMatchObject({ kind: "collection", step: "fields" });
    return { h, fields };
  }
  /** The user's unsent edits: a typed name and the status values. */
  const unsent = (fields: ClassifierTurnOutcome) => {
    const values = valuesOf(fields);
    return {
      name: "My Notes",
      fields: [
        values.fields[0],
        values.fields[1],
        { name: "status", kind: "enum", values: ["open", "done"] },
      ],
    };
  };

  it("edits on top of the sent values: adds a row, keeps a save-refusal note but not an earlier edit's, and names what it could not decide", async () => {
    const { h, fields } = await fieldsForm();
    // The fields form asked again after the save refused the name memos.
    const state = stateOf(fields);
    const noted: ClassifierTurnOutcome = {
      ...fields,
      pending: {
        ...fields.pending!,
        note: "memos already exists; choose another name.",
        state: { ...state, plan: { ...state.plan, taken: "memos" } },
      },
    };
    const classifier = scriptedClassifier({ kind: "answer", rules: [ADD_PRIORITY] });
    const edited = await h
      .controller(classifier)
      .run(typed(noted, "also add a priority field", unsent(fields)));
    recorded(edited);
    expect(purposes(edited)).toEqual(["classifier-round-1-membership", "classifier-form-edit"]);
    // Round 1 and the edit round see the sent values, not the saved ones.
    for (const request of classifier.requests)
      expect(request.state.pending_question).toMatchObject({
        kind: "input",
        values: { "Collection name": "My Notes" },
      });
    expect(edited).toMatchObject({
      next: { kind: "pending" },
      summary: "Edited the form: Name the new collection and its fields",
    });
    expect(edited.pending).toEqual({
      ...noted.pending,
      form: {
        ...fields.pending!.form,
        values: { ...unsent(fields), fields: [...unsent(fields).fields, { name: "priority" }] },
      },
      note: 'memos already exists; choose another name. Could not decide Kind of Field "priority"; edit the form directly.',
    });
    // The same request again: priority is a kept row now, so the add is named, and the first edit's note is gone.
    const again = await h
      .controller(scriptedClassifier({ kind: "answer", rules: [ADD_PRIORITY] }))
      .run(typed(edited, "also add a priority field"));
    recorded(again);
    expect(again.pending!.note).toBe(
      'memos already exists; choose another name. Could not decide a new Field "priority": the form already has one of that name; edit the form directly.',
    );
    expect(valuesOf(again)).toEqual(valuesOf(edited));
    expect(h.saves).toHaveLength(0);
  }, 240_000);

  it("refuses values sent for another question instead of editing the saved ones (KST_CLASSIFIER_QUESTION_STALE)", async () => {
    const { h, fields } = await fieldsForm();
    const classifier = scriptedClassifier({ kind: "answer", rules: [ADD_PRIORITY] });
    const refused = await h.controller(classifier).run(
      typed(fields, "also add a priority field", undefined, {
        classifierForm: { turnId: "classifier_other", values: unsent(fields) as JsonValue },
      }),
    );
    recorded(refused);
    expect(refused.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "superseded" } },
      },
    });
    expect(classifier.requests).toHaveLength(0);
  }, 240_000);

  it("keeps the sent values across a request-kind tie, and its answer edits on top of them", async () => {
    const { h, fields } = await fieldsForm();
    const tied = await h
      .controller(
        scriptedClassifier({
          rules: [
            {
              q: /^What is the latest message doing\?$/u,
              probabilities: [
                ["answer", 0.45],
                ["new", 0.4],
              ],
            },
            ADD_PRIORITY,
          ],
        }),
      )
      .run(typed(fields, "also add a priority field", unsent(fields)));
    recorded(tied);
    expect(stateOf(tied)).toMatchObject({
      kind: "tie",
      answering: { turnId: "classifier_asked", values: unsent(fields) },
    });
    const classifier = scriptedClassifier({ rules: [ADD_PRIORITY] });
    const edited = await h.controller(classifier).run(projectReply(tied, "An answer", "answer"));
    recorded(edited);
    expect(purposes(edited)).toEqual(["classifier-form-edit"]);
    expect(valuesOf(edited)).toEqual({
      ...unsent(fields),
      fields: [...unsent(fields).fields, { name: "priority" }],
    });
    expect(stateOf(edited)).toEqual(stateOf(fields));
  }, 240_000);

  it("questions over the classifier's limits give a note, not a handoff", async () => {
    const { h, fields } = await fieldsForm();
    // A kind question offers six kinds and "unchanged": over a six-option limit.
    const classifier = scriptedClassifier(
      { kind: "answer" },
      { ...CLASSIFIER_CONFIGURATION, maxChoiceOptions: 6 },
    );
    const edited = await h
      .controller(classifier)
      .run(typed(fields, "priority", undefined, { route: "classifier-then-agent" }));
    recorded(edited);
    expect(edited.next).toEqual({ kind: "pending" });
    expect(purposes(edited)).toEqual(["classifier-round-1-membership"]);
    expect(edited.pending).toEqual({
      ...fields.pending,
      note: "The change is too large for the classifier to read; edit the form directly.",
    });
  }, 240_000);

  it("a field change asked while the pages form is open re-shows it with a note; a non-answer supersedes the form", async () => {
    const { h, fields } = await fieldsForm();
    const values = valuesOf(fields);
    const pages = await h.controller(scriptedClassifier(NOTES_SCRIPT)).run(
      submitted(fields, {
        ...values,
        fields: [
          values.fields[0],
          values.fields[1],
          { name: "status", kind: "enum", values: ["open", "done"] },
        ],
      }),
    );
    expect(stateOf(pages)).toMatchObject({ step: "pages" });
    const classifier = scriptedClassifier({
      kind: "answer",
      rules: [
        { q: /change the new collection's fields/u, pick: true },
        { q: /change List page shows the records as/u, pick: "Cards" },
      ],
    });
    const edited = await h
      .controller(classifier)
      .run(typed(pages, "add a priority field and show cards"));
    recorded(edited);
    expect(edited.pending).toEqual({
      ...pages.pending,
      form: { ...pages.pending!.form, values: { ...valuesOf(pages), presentation: "cards" } },
      note: "Fields cannot change at this step; cancel and send the request again.",
    });
    // A message classifier reads as something else is not an edit: the form is dropped as for any question.
    const other = await h
      .controller(scriptedClassifier({ kind: "unsupported" }))
      .run(typed(pages, "what is the weather?", valuesOf(pages)));
    recorded(other);
    expect(other).toMatchObject({
      next: { kind: "refused", diagnostic: { code: "KST_CLASSIFIER_REQUEST_UNCOVERED" } },
    });
    expect(other.pending).toBeUndefined();
    expect(h.saves).toHaveLength(0);
  }, 240_000);
});

describe("a new collection's gate approvals", () => {
  it("asks one gate approval for the collection and its pages, and its Approve saves them in one save", async () => {
    const assessment = (reason: string) => ({
      assessmentId: `aa2_b3:${"e".repeat(32)}`,
      reasons: [reason],
    });
    let staleOnce = false;
    const stale = [
      {
        code: "KST_CONFIRMATION_STALE",
        fault: "user",
        message: "The assessment changed",
        repair: { id: "reassess", params: {} },
      },
    ];
    const h = savingProjectHarness(routedProject(["/"]), (_fills, confirmed) => {
      if (confirmed && staleOnce) {
        staleOnce = false;
        return { refused: stale as never };
      }
      return confirmed
        ? undefined
        : { confirm: assessment("the change adds a collection and routes") };
    });
    const script = titleOnly("both");
    const fields = await h
      .controller(scriptedClassifier(script))
      .run(projectTurn("a notes collection with a title, a list page and a record page"));
    const pages = await h
      .controller(scriptedClassifier(script))
      .run(submitted(fields, valuesOf(fields)));
    const review = await h
      .controller(scriptedClassifier(script))
      .run(submitted(pages, valuesOf(pages)));
    expect(summaryOf(review)).toContain("and a record page at /notes/:id");
    // One gate for the whole set; its approval carries the reviewed collection.
    const gated = await h
      .controller(scriptedClassifier(script))
      .run(projectReply(review, "Approve", "approve"));
    recorded(gated);
    expect(gated.pending).toMatchObject({
      question: "Approve this change?",
      form: { kind: "confirm", summary: "the change adds a collection and routes" },
      state: {
        kind: "approval",
        operation: "catalog-instance-create-set",
        confirmation: assessment("the change adds a collection and routes"),
        collection: { plan: { name: "notes" } },
        fills: [
          { template: { library: "Collection" } },
          { template: { library: "CollectionPage" } },
          { template: { library: "RecordPage" } },
        ],
      },
    });
    expect(stateOf(gated).fingerprint.catalog).toEqual(expect.any(String));
    expect(h.saves).toHaveLength(0);
    const rejected = await h
      .controller(scriptedClassifier(script))
      .run(projectReply(gated, "Reject", "reject"));
    expect(rejected).toMatchObject({
      next: { kind: "done" },
      summary: "Rejected; nothing was saved",
    });
    // A stale approval (KST_CONFIRMATION_STALE) refuses and saves nothing.
    staleOnce = true;
    const moved = await h
      .controller(scriptedClassifier(script))
      .run(projectReply(gated, "Approve", "approve"));
    recorded(moved);
    expect(moved).toMatchObject({
      next: { kind: "refused", diagnostic: { code: "KST_CONFIRMATION_STALE" } },
      summary:
        "The assessment changed since your approval. Nothing was saved; send the request again to review the new assessment",
    });
    expect(h.saves).toHaveLength(0);
    const classifier = scriptedClassifier(script);
    const saved = await h.controller(classifier).run(projectReply(gated, "Approve", "approve"));
    recorded(saved);
    expect(saved).toMatchObject({
      next: { kind: "done" },
      summary: expect.stringMatching(/^Created the collection notes and its pages \(Notes, /u),
    });
    expect(classifier.requests).toHaveLength(0);
    expect(h.saves).toHaveLength(1);
    expect(h.source("src/app.tsx")).toMatch(/path: "\/notes".*path: "\/notes\/:id"/su);
  }, 240_000);
});

describe("glue, filters and charts", () => {
  it("toggle: StateBoolean holds a ToggleControl and a Conditional whose when is a Choice over its accessors", async () => {
    const h = await harness({ exports: new Set(["StateBoolean", "ToggleControl", "Conditional"]) });
    const classifier = scriptedClassifier({
      members: ["StateBoolean"],
      rules: [
        { q: /at content\[0\], or end/u, pick: /^ToggleControl/u },
        { q: /at content\[1\], or end/u, pick: /^Conditional/u },
        { q: /at content\[2\], or end/u, pick: "end" },
        { q: /with ToggleControl as content\[0\]: The switch label/u, pick: '"Details"' },
        { q: /with Conditional as content\[1\]: The accessor tested/u, pick: /the binding value/u },
        {
          q: /with Conditional as content\[1\]: Shown while the accessor is truthy/u,
          pick: /^Banner/u,
        },
        { q: /with Banner as content\[1\]\/content: The banner text/u, pick: '"banner"' },
      ],
    });
    const outcome = await controllerFor(h, classifier).run(
      turn("A Details switch that reveals a Hello banner."),
    );
    expect(outcome, outcome.summary).toMatchObject({ next: { kind: "done" } });
    recorded(outcome);
    // `when` lists only StateBoolean's value accessor: setValue takes an argument; show, hide and toggle are actions.
    const when = round1(classifier).find(([, question]) =>
      /with Conditional as content\[1\]: The accessor tested/u.test(question.instructions),
    )![1];
    expect(Object.values(when.criteria!)).toEqual(["the binding value (() => boolean)"]);
    // ToggleControl's value and setValue bind by name without a question.
    expect(
      round1(classifier).some(([, question]) =>
        /with ToggleControl as content\[0\]: The enclosing StateBoolean/u.test(
          question.instructions,
        ),
      ),
    ).toBe(false);
    const trace = outcome.trace as Record<string, any>;
    expect(trace.interpretations).toEqual(
      expect.arrayContaining([
        "  content[0]: ToggleControl",
        "  content[1]: Conditional",
        "  content[1]/when: value",
      ]),
    );
    expect(await h.revisions()).toBe(2);
    expect(await h.headMain()).toContain("<StateBoolean />");
    const own = await h.headAt(instanceModule("state-boolean"));
    expect(own).toContain("<Switch");
    expect(own).toMatch(/<Show when=\{shown\d*\(\)\}/u);
    expect(own).toMatch(/Boolean\(props\d*\.value\(\)\)/u);
    expect(own).toMatch(/>\s*Details\s*</u);
    expect(own).toContain('"banner"');
    expect(own).not.toContain("hole(");
  }, 120_000);

  it("filter and chart: FieldFilter over a DataSource whose views are a RowsChart and a RowsTable", async () => {
    const h = await harness({
      exports: new Set(["FieldFilter", "DataSource", "RowsChart", "RowsTable"]),
    });
    const classifier = scriptedClassifier({
      members: ["FieldFilter of projects"],
      rules: [
        { q: /FieldFilter of projects:.*Does the request ask to filter by status\?/u, pick: true },
        { q: /FieldFilter of projects:.*label for status/u, pick: '"Status"' },
        { q: /FieldFilter of projects: RecordList or DataSource/u, pick: /^DataSource/u },
        { q: /with DataSource as content: .*at content\/views\[0\], or end/u, pick: /^RowsChart/u },
        { q: /with DataSource as content: .*at content\/views\[1\], or end/u, pick: /^RowsTable/u },
        { q: /with DataSource as content: .*at content\/views\[2\], or end/u, pick: "end" },
        { q: /with RowsChart as content\/views\[0\]: Chart presentation/u, pick: '"bar"' },
        {
          q: /with RowsChart as content\/views\[0\]: The chart's dataset label/u,
          pick: '"Projects"',
        },
        {
          q: /with RowsTable as content\/views\[1\]: The first column's field/u,
          pick: /the field title/u,
        },
        {
          q: /with RowsTable as content\/views\[1\]: The second column's field/u,
          pick: /the field status/u,
        },
      ],
    });
    const outcome = await controllerFor(h, classifier).run(
      turn(
        'Projects filtered by "Status", charted by status as "Projects" bars and listed in a table.',
      ),
    );
    expect(outcome, outcome.summary).toMatchObject({ next: { kind: "done" } });
    recorded(outcome);
    // RowsChart and RowsTable need DataSource's rows: neither is a construction of its own.
    const trace = outcome.trace as Record<string, any>;
    expect((trace.constructions as { label: string }[]).map((row) => row.label).sort()).toEqual([
      "Banner",
      "DataSource of projects",
      "DataSource of tasks",
      "FieldFilter of projects",
      "FieldFilter of tasks",
    ]);
    expect(trace.interpretations).toEqual(
      expect.arrayContaining([
        "  fields: status",
        "  content: DataSource",
        "  content/views[0]: RowsChart",
        "  content/views[0]/groupField: status (only candidate)",
        "  content/views[1]: RowsTable",
      ]),
    );
    // status is the only enum, boolean or date field, so RowsChart's groupField is fixed rather than asked.
    expect(
      sent(classifier).some((question) =>
        /with RowsChart as content\/views\[0\]: The enum, boolean or date field/u.test(
          question.instructions,
        ),
      ),
    ).toBe(false);
    expect(await h.revisions()).toBe(2);
    expect(await h.headMain()).toContain("<ProjectsFieldFilter />");
    const own = await h.headAt(instanceModule("projects-field-filter"));
    // The chosen filter input keeps its fixed kind and options; DataSource reads FieldFilter's filters by name.
    expect(own).toContain("<FilterBar fields={");
    expect(own).toContain(
      '{ name: "status", label: "Status", kind: "enum", options: ["active", "archived"], colors: [{ value: "active", color: "blue" }, { value: "archived", color: "green" }] }',
    );
    expect(own).toContain("<ProjectsFieldFilterContent filters={filters} />");
    expect(own).toContain("BarChart");
    expect(own).toContain("DataTable");
    expect(own).not.toContain("hole(");
  }, 120_000);
});

describe("ephemeral targets", () => {
  /** Every file under `.karst` whose name or bytes name `programId`, relative to the project root. */
  async function filesNaming(root: string, programId: string): Promise<string[]> {
    const found: string[] = [];
    async function walk(directory: string): Promise<void> {
      for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
          await walk(path);
          continue;
        }
        if (
          entry.name.includes(programId) ||
          (await readFile(path).catch(() => Buffer.alloc(0))).includes(programId)
        )
          found.push(relative(root, path));
      }
    }
    await walk(join(root, ".karst"));
    return found.sort();
  }

  /**
   * The runtime's composition over a real project directory: the durable FS program store, the
   * generation store holding markers, the ID registry and lifetime records shared by the service
   * and the generation runner, and per target the runtime's backings (memory authoring and
   * evidence for a live ephemeral program, FS otherwise). Generation runs drive the real
   * controller under `classifier-only` with `script`.
   */
  async function composed(
    options: {
      readonly script?: Script;
      readonly beforeSave?: (programId: string) => Promise<void>;
    } = {},
  ) {
    const { serverInterpreterEnvironmentModulePath } = await import("@karst/app-host/publication");
    const authority: ProgramHostAuthority = {
      ...HOST,
      serverModules: {
        [serverInterpreterEnvironmentModulePath("karst/db")]: Object.values(HOST.serverModules)[0]!,
        [serverInterpreterEnvironmentModulePath("karst/auth")]: "export const currentUser = 1;\n",
        // Every server image publishes the catalog helpers' bridge.
        [serverInterpreterEnvironmentModulePath("karst/catalog/logic")]:
          "export const filterBarWhere = 1;\n",
      },
    };
    const root = await mkdtemp(join(tmpdir(), "karst-classifier-ephemeral-"));
    const project = { root, karstDirectory: join(root, ".karst") };
    await mkdir(join(project.karstDirectory, "state"), { recursive: true });
    const lease = await acquireProjectMutationLease(project);
    const store = new FsProgramStore(project, lease, {
      projectId: "local-app:classifier-ephemeral" as ProjectInstanceId,
      material: programMaterialCodecV1(),
    });
    const generation: FsProgramGenerationStore = new FsProgramGenerationStore(project, lease, {
      programHead: async (id) => (await service.open(id))?.head.revisionId ?? null,
      createCheck: (id) => ids.runRefusal(id),
    });
    const lifetimes = createProgramLifetimes({
      durable: store,
      marked: (id) => ids.ephemeral(id),
    });
    const ids = createProgramIds({ lifetimes, durable: store, generation });
    const files = Object.entries(APP).map(([path, source]) => ({
      path,
      kind: "module" as const,
      bytes: UTF8.encode(source),
    }));
    const history = {
      readCatalogRecords: () => new Map(),
      accepted: () => ({ ...SELECTOR }) as unknown as AcceptedProjectRevisionV3,
      loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) =>
        ({
          kind: "loaded",
          value: {
            ...at,
            admissionConfiguration: {
              defaultExecutor: { client: "esm", server: "esm" },
              interpreterProfile: "relaxed",
              ssr: false,
              candidateDiscoveryMode: "nf",
            },
          },
          material: { source: { revision: 1, files } },
          work: {},
        }) as never,
    } satisfies ProgramServicePorts["history"];
    const service = createProgramService({
      ids,
      store,
      history,
      hostAuthority: async () => authority,
      dependencies: async () => templateProgramDependencies(CLIENT_PACKAGES),
      templates: {
        library: libraryTemplateRecords().filter((row) =>
          CLASSIFIER_TEST_TEMPLATE_EXPORTS.has(row.export),
        ) as readonly LibraryTemplateRecordV1[],
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      },
    });
    // Observes each settlement the target adapters make: its program and whether the covered fast path ran.
    const saves: { readonly programId: string; readonly fastPath: boolean }[] = [];
    const observed: typeof service = {
      ...service,
      async savePrepared(prepared) {
        await options.beforeSave?.(prepared.programId);
        const result = await service.savePrepared(prepared);
        if (result.kind === "saved")
          saves.push({ programId: prepared.programId, fastPath: result.fastPath });
        return result;
      },
    };
    const owners = new Map<string, SourceTargetOwnerV1>();
    const toolHost = createSourceTargetToolHostV1({
      owner: (selected) => {
        if (selected.kind !== "program") throw new Error("Program targets only");
        const existing = owners.get(selected.programId);
        if (existing !== undefined) return existing;
        const ephemeral = ids.live(selected.programId as never);
        const adapter = createProgramSourceTargetAdapterV1({
          programId: selected.programId,
          service: observed,
          history,
        });
        const owner = {
          adapter,
          coordinator: createSourceTargetAuthoringCoordinatorV1({
            target: selected,
            adapter,
            backing: ephemeral
              ? createMemorySourceTargetAuthoringBackingV1()
              : createFsSourceTargetAuthoringBackingV1(
                  project.karstDirectory,
                  selected,
                  {},
                  adapter,
                ),
          }),
        };
        owners.set(selected.programId, owner);
        return owner;
      },
    });
    // The runtime's wrapper: a saved result of a run's own conversation settles its run.
    const host: SourceTargetToolHostV1 = {
      ...toolHost,
      async mutate(selected, request) {
        const programId = selected.kind === "program" ? selected.programId : undefined;
        const runId = programId === undefined ? null : (runner.runningRunId(programId) ?? null);
        if (runId !== null) await generation.recordSubmission(programId!, runId);
        const result = await toolHost.mutate(selected, request);
        if (runId !== null) await runner.sourceSettled(programId!, result);
        return result;
      },
    };
    const surface = createSourceTargetToolSurfaceV1({ host });
    let invocation = 0;
    async function call(
      programId: string,
      name: string,
      args: Record<string, unknown>,
      key = SESSION,
    ): Promise<Record<string, any>> {
      const result = (await surface.call(
        name,
        { target: { kind: "program", programId }, ...args },
        {
          revision: 1,
          transport: "mcp",
          invocationId: `ati1_b3:${(++invocation).toString(16).padStart(32, "e")}`,
          attachment: { revision: 1, client: "pi", key },
        },
      )) as { structuredContent: Record<string, any> };
      return result.structuredContent;
    }
    const runner = createProgramGeneration({
      service,
      generation,
      mintRunId: () => "run-1",
      ids,
      sessions: () =>
        fakeProgramChild({
          async classifierTurn(programId, input, signal) {
            const outcome = await createClassifierController({
              catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
              client: scriptedClassifier(options.script ?? ARCHIVE_SCRIPT).client,
              host: () => classifierHost(host),
              spellCheck: async () => false,
              catalog: programClassifierCatalog(() => service),
            }).run(
              turn(input.prompt ?? input.generation.instructions, {
                target: { kind: "program", programId },
                mode: "generation",
                route: "classifier-only",
                generation: input.generation,
                signal,
              }),
            );
            if (outcome.next.kind === "handoff") throw new Error("classifier-only never hands off");
            const step: ClassifierTurnStep =
              outcome.next.kind === "pending"
                ? { kind: "pending", question: outcome.pending!.question, turnId: "classifier_1" }
                : outcome.next;
            return { step, state: { connection: "idle", contextToken: null } };
          },
        }),
    });
    cleanup.push(async () => {
      runner.close();
      await service.close();
      await lease.close();
      await rm(root, { recursive: true, force: true });
    });
    await runner.recover();
    /** A live ephemeral program (host-minted, marked) settled once with `Main`, or a durable one. */
    async function program(
      persistence: "ephemeral" | "durable",
      hint: string,
    ): Promise<{ readonly programId: string; readonly head: string }> {
      let programId = hint;
      if (persistence === "ephemeral") {
        const minted = await ids.createMarked({
          hint,
          invocation: `ati1_b3:${(++invocation).toString(16).padStart(32, "d")}`,
        });
        if (!minted.ok) throw new Error(JSON.stringify(minted));
        programId = minted.programId;
      }
      const created = await service.create({
        programId: programId as never,
        files: [{ path: `karst-programs/${programId}/main.tsx`, source: MAIN_SOURCE }],
        ...(persistence === "ephemeral" ? { persistence } : {}),
      });
      if (created.kind !== "saved") throw new Error(JSON.stringify(created));
      return { programId, head: created.revision.revisionId };
    }
    const revisions = async (programId: string) =>
      (await service.history(programId as never))?.length ?? 0;
    const mainOf = async (programId: string) =>
      (await service.open(programId as never))!.head.material.modules.find(
        (module) => module.path === `karst-programs/${programId}/main.tsx`,
      )!.source;
    const draftOf = async (programId: string) =>
      (await toolHost.observe({ kind: "program", programId }, SESSION, "draft")).files.find(
        (file) => file.path === `karst-programs/${programId}/main.tsx`,
      )?.source;
    /** Only the program's marker (its generation record) may name an unsaved program on disk. */
    const onDisk = (programId: string) => filesNaming(root, programId);
    const marker = (programId: string) => [`.karst/state/programs/generation/${programId}.json`];
    return {
      service,
      store,
      ids,
      lifetimes,
      runner,
      host,
      call,
      saves,
      program,
      revisions,
      mainOf,
      draftOf,
      onDisk,
      marker,
    };
  }
  type Composed = Awaited<ReturnType<typeof composed>>;
  const forTarget = (programId: string) => ({
    target: { kind: "program" as const, programId },
  });
  const unsaved = (settledHead: string) => ({
    persistence: "ephemeral",
    settledHead,
    savedHead: null,
  });
  const recordList = (programId: string, module: string, fills: Record<string, unknown> = {}) => ({
    template: { library: "RecordList" },
    placement: { kind: "new-module", path: `karst-programs/${programId}/${module}.tsx` },
    fills: {
      collection: { kind: "literal", value: "projects" },
      titleField: { kind: "field-path", path: ["title"] },
      detailField: { kind: "field-path", path: ["status"] },
      sortDescending: { kind: "literal", value: false },
      presentation: { kind: "literal", value: "table" },
      ...fills,
    },
  });
  /** An `application_write` of one create. */
  const createOf = (fill: Record<string, unknown>) => ({
    operations: [{ kind: "instance.create", ...fill }],
  });
  const settledOf = async (h: Composed, programId: string) =>
    (await h.service.open(programId as never))!.head.revisionId;

  it("a covered fill set creates a generation run's fresh ephemeral reservation in memory", async () => {
    const h = await composed({
      script: {
        members: ["RecordList of projects", "Banner"],
        rules: [{ q: /Banner: The banner text/u, pick: '"welcome banner"' }],
      },
    });
    const generated = await h.runner.generate({
      origin: "application",
      prompt: "a projects table with a welcome banner",
      persistence: "ephemeral",
      name: "req-t07",
    });
    if (!generated.ok) throw new Error(JSON.stringify(generated));
    await h.runner.idle();
    const { programId } = generated;
    const status = await h.runner.status({ programId });
    expect(status.run).toMatchObject({ status: "settled", settledRevisionId: status.head });
    expect(h.service.persistence(programId as never)).toBe("ephemeral");
    const head = (await h.service.open(programId as never))!.head;
    expect(head.baseRevisionId).toBeNull();
    expect(await h.revisions(programId)).toBe(1);
    const main = await h.mainOf(programId);
    expect(main).toContain("export default function Main()");
    expect(main).toContain("<ProjectsRecordList />");
    expect(main).toContain("<Banner />");
    // A create's source never qualified, so it takes the full path (no covered skip), as for a durable reservation.
    expect(h.saves).toEqual([{ programId, fastPath: false }]);
    expect(await h.store.list()).toEqual([]);
    expect(await h.onDisk(programId)).toEqual(h.marker(programId));
  }, 120_000);

  it("refused fills settle nothing: on a settled head and on a fresh reservation", async () => {
    const h = await composed();
    const { programId, head } = await h.program("ephemeral", "orders");
    const missing = recordList(programId, "List");
    delete (missing.fills as Record<string, unknown>).titleField;
    const refused = await h.call(programId, "application_write", createOf(missing));
    expect(refused, JSON.stringify(refused)).toMatchObject({
      status: "refused",
      ...unsaved(head),
      diagnostics: [{ code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED" }],
    });
    expect(await h.revisions(programId)).toBe(1);
    // A host fill set into a reservation without a settled head: nothing is created.
    const minted = await h.ids.createMarked({
      hint: "empty",
      invocation: `ati1_b3:${"c".repeat(32)}`,
    });
    if (!minted.ok) throw new Error(JSON.stringify(minted));
    const fresh = minted.programId;
    const set = await h.host.mutate(
      { kind: "program", programId: fresh },
      {
        context: {
          revision: 1,
          transport: "program-direct",
          invocationId: `ati1_b3:${"b".repeat(32)}`,
          attachment: { revision: 1, client: "pi", key: SESSION },
        },
        operation: "catalog-instance-create-set",
        templateFills: [missing as unknown as SourceTargetTemplateFillRequestV1],
      },
    );
    expect(set).toMatchObject({
      status: "refused",
      persistence: "ephemeral",
      settledHead: null,
      savedHead: null,
      basis: { kind: "program", intent: "create", head: null, persistence: "ephemeral" },
    });
    expect(await h.service.open(fresh as never)).toBeNull();
    expect(h.ids.live(fresh as never)).toBe(true);
    expect(h.saves).toEqual([]);
    for (const id of [programId, fresh]) expect(await h.onDisk(id), id).toEqual(h.marker(id));
  }, 120_000);

  it("pi: the template tools read and fill the unsaved head on the covered fast path, as on a durable target", async () => {
    const h = await composed();
    const ephemeral = await h.program("ephemeral", "orders");
    const durable = await h.program("durable", "durable-orders");
    const listed = await h.call(ephemeral.programId, "template_search", {});
    expect(listed, JSON.stringify(listed).slice(0, 500)).toMatchObject({ outcome: "listed" });
    expect(JSON.stringify(listed)).toContain("RecordList");
    const read = await h.call(ephemeral.programId, "template_read", {
      template: { library: "RecordList" },
      fills: {},
    });
    expect(read, JSON.stringify(read).slice(0, 500)).toMatchObject({ outcome: "read" });
    // One covered fill on each target: both take the covered fast path.
    const fill = async (programId: string) => {
      const result = await h.call(
        programId,
        "application_write",
        createOf(recordList(programId, "List")),
      );
      expect(result, JSON.stringify(result)).toMatchObject({
        status: "saved",
        entries: [{ outcome: "changed", covered: true }],
      });
      return result;
    };
    const unsavedFill = await fill(ephemeral.programId);
    const savedFill = await fill(durable.programId);
    expect(unsavedFill).toMatchObject(unsaved(unsavedFill.savedBasis.head));
    expect(savedFill).toMatchObject({
      persistence: "durable",
      savedHead: savedFill.savedBasis.head,
    });
    expect(h.saves).toEqual(
      [ephemeral, durable].map(({ programId }) => ({ programId, fastPath: true })),
    );
    expect(await h.revisions(ephemeral.programId)).toBe(2);
    expect(await h.onDisk(ephemeral.programId)).toEqual(h.marker(ephemeral.programId));
    // The durable target, for contrast, wrote its revisions and authoring records.
    expect((await h.onDisk(durable.programId)).length).toBeGreaterThan(1);
  }, 120_000);

  it("classifier-only: a covered chat request saves an unsaved revision on the settled head, as on a durable one", async () => {
    const h = await composed();
    const { programId, head } = await h.program("ephemeral", "orders");
    const durable = await h.program("durable", "durable-orders");
    for (const id of [programId, durable.programId]) {
      const outcome = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(
        turn(MESSAGE, forTarget(id)),
      );
      expect(outcome, outcome.summary).toMatchObject({ next: { kind: "done" } });
      recorded(outcome);
    }
    expect(await h.revisions(programId)).toBe(2);
    expect((await h.service.open(programId as never))!.head.baseRevisionId).toBe(head);
    expect(await h.mainOf(programId)).toContain("<ProjectsRecordList />");
    // The same submission path on either store. Both are edit fills on a settled head (the creates
    // went through the service directly), but this script's fill carries a server Where literal
    // (status equals "archived") that only an installed checker verdict covers, and this harness has
    // none: the fill is uncovered on either store, so neither takes the covered fast path. The
    // covered fast path on an unsaved edit fill is the pi case above.
    expect(h.saves).toEqual([
      { programId, fastPath: false },
      { programId: durable.programId, fastPath: false },
    ]);
    expect((await h.store.list()).map((row) => row.programId)).toEqual([durable.programId]);
    expect(await h.onDisk(programId)).toEqual(h.marker(programId));
  }, 120_000);

  it("an end racing the turn reports KST_PROGRAM_ENDED, not a controller fault: at the catalog read and at the save", async () => {
    // `ending` names the program the next settlement ends just before it saves.
    let ending: string | undefined;
    const h: Composed = await composed({
      beforeSave: async (programId) => {
        if (programId === ending) await h.lifetimes.end(programId as never, "discarded");
      },
    });
    const ended = (programId: string) => ({
      kind: "refused",
      diagnostic: {
        code: "KST_PROGRAM_ENDED",
        fault: "user",
        repair: { id: "generate-fresh-program", params: { reason: "discarded", programId } },
      },
    });
    // Ended after the turn observed the target, before its catalog read.
    const first = await h.program("ephemeral", "orders");
    const atCatalog = await controllerFor(
      {
        host: h.host,
        service: {
          ...h.service,
          async templateCatalog(request) {
            await h.lifetimes.end(first.programId as never, "discarded");
            return h.service.templateCatalog(request);
          },
        },
      },
      scriptedClassifier(ARCHIVE_SCRIPT),
    ).run(turn(MESSAGE, forTarget(first.programId)));
    expect(atCatalog.next, atCatalog.summary).toMatchObject(ended(first.programId));
    recorded(atCatalog);
    // Ended after the fill set was prepared on the settled head, as its save begins.
    const second = await h.program("ephemeral", "invoices");
    ending = second.programId;
    const atSave = await controllerFor(h, scriptedClassifier(ARCHIVE_SCRIPT)).run(
      turn(MESSAGE, forTarget(second.programId)),
    );
    expect(atSave.next, atSave.summary).toMatchObject(ended(second.programId));
    recorded(atSave);
    expect(h.saves).toEqual([]);
  }, 120_000);

  it("classifier-then-agent: the handoff names the settled head and Pi's accept_draft settles an unsaved revision", async () => {
    const h = await composed();
    const { programId, head } = await h.program("ephemeral", "orders");
    const outcome = await controllerFor(
      h,
      scriptedClassifier({ ...ARCHIVE_SCRIPT, leftover: "burndown chart" }),
    ).run(
      turn(`${MESSAGE} and a burndown chart`, {
        route: "classifier-then-agent",
        ...forTarget(programId),
      }),
    );
    expect(outcome.next.kind).toBe("handoff");
    expect((outcome.next as { prompt: string }).prompt).toContain(
      `Basis: program ${programId} at head ${head}; the working draft has unsaved edits.`,
    );
    expect(await h.revisions(programId)).toBe(1);
    expect(await h.draftOf(programId)).toContain("<ProjectsRecordList />");
    const accepted = await h.call(programId, "accept_draft", {});
    expect(accepted, JSON.stringify(accepted)).toMatchObject({
      status: "saved",
      ...unsaved(accepted.savedBasis.head),
    });
    expect(await h.mainOf(programId)).toContain("<ProjectsRecordList />");
    expect(await h.store.list()).toEqual([]);
    expect(await h.onDisk(programId)).toEqual(h.marker(programId));
  }, 120_000);

  it("pending questions bind to the settled head: resumed, then stale after a successor, then KST_PROGRAM_ENDED after the end", async () => {
    const h = await composed();
    const { programId, head } = await h.program("ephemeral", "orders");
    const controller = () => controllerFor(h, scriptedClassifier(TITLE_TIE));
    const ask = async () => {
      const asked = await controller().run(turn(MESSAGE, forTarget(programId)));
      expect(asked.pending).toMatchObject({
        state: {
          kind: "tie",
          fingerprint: { head: await settledOf(h, programId), draft: "clean" },
        },
      });
      return asked;
    };
    const first = await ask();
    expect((first.pending!.state as Record<string, any>).fingerprint.head).toBe(head);
    const resumed = await controller().run(
      reply(first, "title", optionKey(first, "title"), forTarget(programId)),
    );
    expect(resumed, resumed.summary).toMatchObject({ next: { kind: "done" } });
    expect(await h.revisions(programId)).toBe(2);
    // Another conversation settles a successor: the question asked on the older head is stale.
    const second = await ask();
    const other = await h.call(
      programId,
      "source_edit",
      {
        files: [
          {
            kind: "write",
            path: `karst-programs/${programId}/Other.tsx`,
            source: "export function Other() { return <p>other</p>; }\n",
          },
        ],
      },
      "other",
    );
    expect(other, JSON.stringify(other)).toMatchObject({
      status: "saved",
      ...unsaved(other.savedBasis.head),
    });
    const stale = await controller().run(
      reply(second, "title", optionKey(second, "title"), forTarget(programId)),
    );
    expect(stale.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "head" } },
      },
    });
    recorded(stale);
    // After the program ends, a resume (and any turn) refuses with its end, coded and recorded.
    const third = await ask();
    expect(await h.lifetimes.end(programId as never, "discarded")).toMatchObject({ ok: true });
    const ended = await controller().run(
      reply(third, "title", optionKey(third, "title"), forTarget(programId)),
    );
    expect(ended.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_PROGRAM_ENDED",
        fault: "user",
        repair: { id: "generate-fresh-program", params: { reason: "discarded", programId } },
      },
    });
    recorded(ended);
    expect(await h.store.list()).toEqual([]);
    expect(await h.onDisk(programId)).toEqual(h.marker(programId));
  }, 120_000);

  it("saves a template-authored program with unchanged revision IDs; later fills land durably", async () => {
    const h = await composed();
    const { programId } = await h.program("ephemeral", "orders");
    const filled = await h.call(
      programId,
      "application_write",
      createOf(recordList(programId, "List")),
    );
    expect(filled, JSON.stringify(filled)).toMatchObject({
      status: "saved",
      entries: [{ outcome: "changed", covered: true }],
      ...unsaved(filled.savedBasis.head),
    });
    const chain = await h.service.history(programId as never);
    expect(
      await h.service.saveEphemeral(
        { programId: programId as never, expectedHead: filled.savedBasis.head },
        async () => undefined,
      ),
    ).toMatchObject({ kind: "saved", head: filled.savedBasis.head, resumed: false });
    // The durable chain is the unsaved one, record for record.
    expect(await h.store.history(programId as never)).toEqual(chain);
    expect(h.service.persistence(programId as never)).toBe("durable");
    const next = await h.call(
      programId,
      "application_write",
      createOf(recordList(programId, "More")),
    );
    expect(next, JSON.stringify(next)).toMatchObject({
      status: "saved",
      persistence: "durable",
      savedHead: next.savedBasis.head,
    });
    expect((await h.store.open(programId as never))?.head).toMatchObject({
      revisionId: next.savedBasis.head,
      baseRevisionId: filled.savedBasis.head,
    });
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
describe("template instance edits by slot", () => {
  const MESSAGE = "make the row action archive projects";
  /** The edit round's target: the one template instance. */
  const TARGET: Rule = {
    q: /^Which existing collection, template instance or element/u,
    pick: /\(library:RecordList\) in /u,
  };
  const SCRIPT: Script = {
    kind: "edit",
    rules: [
      TARGET,
      { q: /Which slot of the template instance /u, pick: /rowActions\[0\]\/value/u },
      { q: /The value the field is set to/u, pick: /archived/u },
    ],
  };
  const NO_SLOT: Script = {
    kind: "edit",
    rules: [TARGET, { q: /Which slot of the template instance /u, pick: "none" }],
  };
  async function seeded(
    options: { readonly wrap?: Wrap; readonly action?: "SetFieldAction" } = {},
  ) {
    const h = await harness(options);
    const filled = await h.call("application_write", {
      operations: [
        {
          kind: "instance.create",
          template: { library: "RecordList" },
          placement: { kind: "new-module", path: `karst-programs/${PROGRAM}/List.tsx` },
          fills: {
            collection: { kind: "literal", value: "projects" },
            titleField: { kind: "field-path", path: ["title"] },
            detailField: { kind: "field-path", path: ["status"] },
            sortDescending: { kind: "literal", value: false },
            presentation: { kind: "literal", value: "table" },
            rowActions: {
              kind: "child-list",
              items: [
                {
                  key: "c:status",
                  // A row action's own choice slot: the value SetFieldAction sets.
                  template: { library: options.action ?? "SetFieldAction" },
                  fills: {
                    rowId: { kind: "scope-binding", name: "rowId" },
                    field: { kind: "field-path", path: ["status"] },
                    value: { kind: "literal", value: "active" },
                  },
                },
              ],
            },
          },
        },
      ],
    });
    expect(filled, JSON.stringify(filled)).toMatchObject({ status: "saved" });
    const listed = await h.call("template_instance_list", {});
    const id = listed.instances[0].id as string;
    return { ...h, id, read: () => h.call("template_instance_read", { id }) };
  }

  it("updates one recorded child slot in one save, preserving the root and child key", async () => {
    const h = await seeded();
    const before = (await h.read()).instance;
    const revisions = await h.revisions();
    const mutations: string[] = [];
    const host: SourceTargetToolHostV1 = {
      ...h.host,
      mutate: async (target, request) => {
        mutations.push(request.operation ?? "source");
        return h.host.mutate(target, request);
      },
    };
    const classifier = scriptedClassifier(SCRIPT);
    const result = await controllerFor({ ...h, host }, classifier).run(turn(MESSAGE));
    expect(result.next, result.summary).toEqual({ kind: "done" });
    recorded(result);
    expect(mutations).toEqual(["catalog-instance-update"]);
    expect(await h.revisions()).toBe(revisions + 1);
    const after = (await h.read()).instance;
    expect(after.root).toEqual(before.root);
    expect(after.record.id).toBe(before.record.id);
    expect(after.record.fills.rowActions.items[0]).toMatchObject({
      key: "c:status",
      fills: { value: { kind: "literal", value: "archived" } },
    });
    expect(after.record.fills.titleField).toEqual(before.record.fills.titleField);
    expect(after.status.integrity).toBe("clean");
    expect(
      sent(classifier).filter((question) =>
        /The value the field is set to/u.test(question.instructions),
      ),
    ).toHaveLength(1);
  }, 120_000);

  it("a pick on a column header inside RecordListView lists the RecordList instance and asks its slot", async () => {
    const h = await seeded();
    const observed = await h.host.observe(target, SESSION, "draft");
    const semantic = observed.semantic!;
    const view = semantic.rows.find(
      (fact) => fact.row.kind === "element" && fact.source.startsWith("<RecordListView"),
    )!;
    const roster = semantic.roster;
    if (!("basis" in roster)) throw new Error("a program target reads a program roster");
    const basis = roster.basis;
    // The capture resolves a <th> below the composite's root to its use and carries the tag as `part`.
    const page = {
      validation: { reselect: [] },
      candidates: {
        snapshotId: "snap-list",
        route: "/",
        title: "Projects",
        status: "ok",
        picks: [
          {
            position: 0,
            text: "Title",
            kind: "links",
            links: [
              {
                role: "element",
                occurrence: { kind: "component-use", basis, site: view.address.ref },
              },
            ],
            part: "th",
          },
        ],
        rows: [],
        components: [],
        automatic: false,
        bases: [{ page: basis, source: basis }],
        incomplete: [],
        evidence: "complete",
      },
    } as unknown as ClassifierTurnInput["page"];
    const classifier = scriptedClassifier({
      kind: "edit",
      rules: [
        { q: /Which slot of the template instance /u, pick: "none" },
        { q: /template instance/u, pick: /\(library:RecordList\) in /u },
      ],
    });
    const ran = await controllerFor(h, classifier).run(turn("rename this column", { page }));
    // The selected tier offers the instance alone; its slot question follows.
    const asked = Object.assign({}, ...classifier.requests.map((request) => request.questions));
    expect(Object.keys(asked["edit-target-selected"].criteria)).toEqual([h.id, "none"]);
    expect(
      sent(classifier).some((question) =>
        /Which slot of the template instance /u.test(question.instructions),
      ),
    ).toBe(true);
    expect(ran.next).toMatchObject({
      kind: "refused",
      diagnostic: { repair: { params: { reason: "no-covering-slot" } } },
    });
  }, 120_000);

  it("adds items to a recorded list after the ones it has, in one save", async () => {
    const h = await seeded();
    const before = await h.revisions();
    const classifier = scriptedClassifier({
      kind: "edit",
      rules: [
        TARGET,
        { q: /Which slot of the template instance /u, pick: /^add items to rowActions /u },
        {
          q: /Which item does the request ask for at rowActions\[0\], or end\?/u,
          pick: /^RemoveRecordAction/u,
        },
        { q: /Which item does the request ask for at rowActions\[1\], or end\?/u, pick: "end" },
      ],
    });
    const done = await controllerFor(h, classifier).run(turn("add a delete button to each row"));
    expect(done.next, done.summary).toEqual({ kind: "done" });
    recorded(done);
    expect(await h.revisions()).toBe(before + 1);
    const items = (await h.read()).instance.record.fills.rowActions.items;
    expect(items.map((item: { item: string }) => item.item)).toEqual([
      "library:SetFieldAction",
      "library:RemoveRecordAction",
    ]);
    expect(items[0]).toMatchObject({
      key: "c:status",
      fills: { value: { kind: "literal", value: "active" } },
    });

    const toolbar = scriptedClassifier({
      kind: "edit",
      rules: [
        TARGET,
        { q: /Which slot of the template instance /u, pick: /^add items to toolbarActions /u },
        {
          q: /Which item does the request ask for at toolbarActions\[0\], or end\?/u,
          pick: /^CreateRecordAction/u,
        },
        { q: /Which item does the request ask for at toolbarActions\[1\], or end\?/u, pick: "end" },
      ],
    });
    const created = await controllerFor(h, toolbar).run(turn("add a create button"));
    expect(created.next, created.summary).toEqual({ kind: "done" });
    expect(
      (await h.read()).instance.record.fills.toolbarActions.items.map(
        (item: { item: string }) => item.item,
      ),
    ).toEqual(["library:CreateRecordAction"]);
  }, 120_000);

  it("edits a child value under its recorded parent's collection specialization", async () => {
    const h = await seeded({ action: "SetFieldAction" });
    const before = await h.revisions();
    const classifier = scriptedClassifier({
      kind: "edit",
      rules: [
        TARGET,
        { q: /Which slot of the template instance /u, pick: /rowActions\[0\]\/value/u },
        { q: /The value the field is set to/u, pick: /archived/u },
      ],
    });
    const done = await controllerFor(h, classifier).run(
      turn("make the row action archive projects"),
    );
    expect(done.next, done.summary).toEqual({ kind: "done" });
    recorded(done);
    expect(await h.revisions()).toBe(before + 1);
    expect((await h.read()).instance.record.fills.rowActions.items[0]).toMatchObject({
      key: "c:status",
      fills: {
        collection: { kind: "literal", value: "projects" },
        field: { kind: "field-path", path: ["status"] },
        value: { kind: "literal", value: "archived" },
      },
    });
  }, 120_000);

  it("a diverged instance's slot edit merges and keeps a hand edit it does not touch; one that changes the same code offers replace or detach, and the form's cancel preserves the edits", async () => {
    const h = await seeded();
    const listSource = async () =>
      (await h.service.open(PROGRAM))!.head.material.modules.find((file) =>
        file.path.endsWith("/List.tsx"),
      )!;
    const handEdit = async (from: string, to: string) => {
      const list = await listSource();
      expect(list.source).toContain(from);
      const edited = await h.call("source_edit", {
        files: [{ kind: "write", path: list.path, source: list.source.replace(from, to) }],
      });
      expect(edited, JSON.stringify(edited)).toMatchObject({ status: "saved" });
      expect((await h.read()).instance.status.integrity).toBe("diverged");
      return edited;
    };
    const mutations: Parameters<SourceTargetToolHostV1["mutate"]>[1][] = [];
    const host: SourceTargetToolHostV1 = {
      ...h.host,
      mutate: async (at, request) => {
        mutations.push(request);
        return h.host.mutate(at, request);
      },
    };
    const ACTIVE: Script = {
      kind: "edit",
      rules: [
        SCRIPT.rules![0]!,
        SCRIPT.rules![1]!,
        { q: /The value the field is set to/u, pick: /active/u },
      ],
    };
    const ACTIVE_MESSAGE = "make the row action set projects active";

    // A hand edit the update does not touch: the slot edit merges, saves once, and keeps the edit.
    await handEdit("<ConfirmedAction", "<ConfirmedAction hold");
    let before = await h.revisions();
    // A change no slot covers is still Pi's.
    const uncovered = await controllerFor({ ...h, host }, scriptedClassifier(NO_SLOT)).run(
      turn(MESSAGE, { route: "classifier-then-agent" }),
    );
    expect(uncovered.next, uncovered.summary).toMatchObject({
      kind: "handoff",
      prompt: expect.stringContaining(`(${h.id}) makes the change the request asks for`),
    });
    recorded(uncovered);
    const merged = await controllerFor({ ...h, host }, scriptedClassifier(SCRIPT)).run(
      turn(MESSAGE),
    );
    expect(merged.next, merged.summary).toEqual({ kind: "done" });
    expect(merged.pending).toBeUndefined();
    recorded(merged);
    expect(mutations.map((request) => [request.operation, request.catalogChanges?.repair])).toEqual(
      [["catalog-instance-update", undefined]],
    );
    expect(await h.revisions()).toBe(before + 1);
    expect((await h.read()).instance).toMatchObject({
      status: { integrity: "diverged" },
      record: { fills: { rowActions: { items: [{ fills: { value: { value: "archived" } } }] } } },
    });
    expect((await listSource()).source).toContain("<ConfirmedAction hold");
    expect((await listSource()).source).toContain('data: { ["status"]: "archived" }');

    // A hand edit of the label the value builds: the update changes the same code, so it refuses
    // and the user picks the repair, asked with the conflicting slot.
    const relabelled = await handEdit(
      'label="Set status to &quot;archived&quot;"',
      'label="Archive"',
    );
    before = await h.revisions();
    const controller = controllerFor({ ...h, host }, scriptedClassifier(ACTIVE));
    const asked = await controller.run(turn(ACTIVE_MESSAGE));
    expect(asked.next, asked.summary).toEqual({ kind: "pending" });
    expect(asked.pending).toMatchObject({
      question: expect.stringMatching(
        /^This instance has hand edits that change the same code as this update \(slot rowActions\[0\]\/value\)\. Replace it with the template's code, discarding every hand edit, and make this update\? Or detach it, keeping its source as ordinary code, without this update\?$/u,
      ),
      state: { kind: "instance-repair", id: h.id },
      form: { kind: "pick", options: [{ key: "replace" }, { key: "detach" }] },
    });
    expect(optionsOf(asked)).toHaveLength(2);
    recorded(asked);
    // The refused update was sent without a repair; nothing was saved.
    expect(mutations.at(-1)).toMatchObject({ operation: "catalog-instance-update" });
    expect(mutations.at(-1)!.catalogChanges?.repair).toBeUndefined();
    expect(await h.revisions()).toBe(before);
    const cancelled = await controller.run(
      reply(asked, "Cancelled the question", { cancel: true }),
    );
    expect(cancelled).toMatchObject({
      next: { kind: "done" },
      summary: "Dropped the question; nothing was built",
    });
    expect(await h.revisions()).toBe(before);
    expect((await h.service.open(PROGRAM))!.head.revisionId).toBe(relabelled.savedBasis.head);
    const replaced = await controller.run(reply(asked, "replace", "replace"));
    expect(replaced.next, replaced.summary).toEqual({ kind: "done" });
    recorded(replaced);
    expect(mutations.at(-1)!.catalogChanges?.repair).toEqual({
      kind: "replace",
      discardEdits: true,
    });
    expect(await h.revisions()).toBe(before + 1);
    expect((await h.read()).instance).toMatchObject({
      status: { integrity: "clean" },
      record: {
        id: h.id,
        fills: {
          rowActions: { items: [{ key: "c:status", fills: { value: { value: "active" } } }] },
        },
      },
    });
    expect((await listSource()).source).not.toContain("<ConfirmedAction hold");

    // The same conflict again exercises Detach: the instance ends and its hand-edited source stays.
    await handEdit('label="Set status to &quot;active&quot;"', 'label="Activate"');
    const detachedQuestion = await controllerFor({ ...h, host }, scriptedClassifier(SCRIPT)).run(
      turn(MESSAGE),
    );
    expect(detachedQuestion.pending).toMatchObject({ state: { kind: "instance-repair" } });
    const detached = await controllerFor({ ...h, host }, scriptedClassifier(SCRIPT)).run(
      reply(detachedQuestion, "detach", "detach"),
    );
    expect(detached.next, detached.summary).toEqual({ kind: "done" });
    expect(detached.summary).toContain(
      "Detached the template instance; its source is kept and the requested change was not made",
    );
    recorded(detached);
    expect((await h.call("template_instance_list", {})).instances).toEqual([]);
    const plain = (await listSource()).source;
    expect(plain).toContain('label="Activate"');
    // Detach drops the instance's markers; each live query keeps its Router key, a plain string naming the instance.
    expect(plain.replace(/"\w+ [^"\s]*\/(?:root|c:[^"/]+)\/\d+;"/gu, "")).not.toContain(h.id);
  }, 120_000);

  it("a template instance and an element chosen among the candidates are each asked under their own key and saved as one change set; an unchanged entry, an unchanged set and a needed repair", async () => {
    const h = await seeded();
    const SEVERAL: Rule = {
      q: /^Does the latest request ask to change more than one existing thing/u,
      pick: true,
    };
    const count = (pick: string): Rule => ({ q: /^How many existing things/u, pick });
    const INSTANCE: Rule = {
      q: /^Does the latest request ask to change this existing thing\?[\s\S]*The thing: the template instance /u,
      pick: true,
    };
    const HEADING: Rule = {
      q: /^Does the latest request ask to change this existing thing\?[\s\S]*The thing: the element "\w+" <h1> /u,
      pick: true,
    };
    const text = (phrase: string): readonly Rule[] => [
      { q: /Change the text an existing element shows/u, pick: true },
      { q: /which phrase of the request is the new text/u, pick: JSON.stringify(phrase) },
    ];
    const both = (phrase: string): Script => ({
      kind: "edit",
      rules: [SEVERAL, count("two"), INSTANCE, HEADING, ...text(phrase), ...SCRIPT.rules!.slice(1)],
    });
    const message = (phrase: string) => `${MESSAGE} and the heading say "${phrase}"`;
    const ids = (classifier: ReturnType<typeof scriptedClassifier>) =>
      classifier.requests.flatMap((request) => Object.keys(request.questions));
    const named =
      /\nThis question is about one existing thing alone[^\n]*\nThe thing: the template instance \w+ \(library:RecordList\) in /u;
    const before = await h.revisions();
    const mutations: Parameters<SourceTargetToolHostV1["mutate"]>[1][] = [];
    const results: SourceTargetResultV1[] = [];
    const host: SourceTargetToolHostV1 = {
      ...h.host,
      mutate: async (at, request) => {
        mutations.push(request);
        const result = await h.host.mutate(at, request);
        results.push(result);
        return result;
      },
    };
    const setTo = async () =>
      (await h.read()).instance.record.fills.rowActions.items[0].fills.value.value;

    // The instance and the heading: each has its own questions, one review covers both, and both changes are one saved revision.
    const classifier = scriptedClassifier(both("Tasks"));
    const outcome = await controllerFor({ ...h, host }, classifier).run(turn(message("Tasks")));
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    const trace = recorded(outcome).trace as Record<string, any>;
    expect(trace.selected).toEqual([h.id, `"Projects" <h1> in Main (${MAIN})`]);
    expect(outcome.summary).toMatch(
      new RegExp(
        `^Changed \\w+ \\(library:RecordList\\) in [^;]*; "Projects" <h1> in Main \\(${MAIN}\\): text: "Tasks"$`,
        "u",
      ),
    );
    // The catalog update first, then the element edit.
    expect(
      mutations.map((request) => [request.operation, request.applicationWrite?.operations]),
    ).toEqual([
      [
        "application-write",
        [
          {
            kind: "instance.update",
            id: h.id,
            changes: {
              fills: {
                rowActions: expect.objectContaining({
                  items: [
                    expect.objectContaining({
                      key: "c:status",
                      fills: expect.objectContaining({
                        value: { kind: "literal", value: "archived" },
                      }),
                    }),
                  ],
                }),
              },
            },
          },
          {
            kind: "nf-edit",
            nfEdit: {
              operations: [
                expect.objectContaining({
                  kind: "jsx.content.set",
                  content: { kind: "text", text: "Tasks" },
                }),
              ],
            },
          },
        ],
      ],
    ]);
    expect(results[0]).toMatchObject({
      status: "saved",
      application: {
        entries: [
          { index: 0, outcome: "changed" },
          { index: 1, outcome: "changed" },
        ],
      },
    });
    expect(ids(classifier)).toEqual(
      expect.arrayContaining([
        `${h.id}-edit-slot`,
        expect.stringMatching(new RegExp(`^${h.id}-edit-value-`, "u")),
        expect.stringMatching(/^e\d+-edit-cap-label$/u),
      ]),
    );
    expect(
      ids(classifier).some(
        (id) =>
          id === "edit-target" ||
          id === "edit-leftover" ||
          id.startsWith("edit-cap-") ||
          id === "edit-slot",
      ),
    ).toBe(false);
    expect(ids(classifier).slice(-3)).toEqual([
      "review1-leftover",
      "review1-next",
      "review1-unasked",
    ]);
    for (const [id, question] of classifier.requests.flatMap((request) =>
      Object.entries(request.questions),
    ))
      if (id.startsWith(`${h.id}-`)) expect(question.instructions, id).toMatch(named);
    expect(await h.revisions()).toBe(before + 1);
    expect(await setTo()).toBe("archived");
    expect(await h.headMain()).toMatch(/<h1>\s*Tasks\s*<\/h1>/u);
    expect(await h.draftMain()).toBe(await h.headMain());

    // The same request again: the host finds the whole set as asked, and nothing is saved.
    const again = await controllerFor({ ...h, host }, scriptedClassifier(both("Tasks"))).run(
      turn(message("Tasks")),
    );
    expect([again.next, again.summary]).toEqual([
      { kind: "done" },
      "Every one of these already has what the request asks for; nothing was changed",
    ]);
    recorded(again);
    expect(results.at(-1)!.status).toBe("unchanged");
    expect(await h.revisions()).toBe(before + 1);

    // Only the heading changes now: the set is saved, and the summary says the instance already was so.
    const partly = await controllerFor({ ...h, host }, scriptedClassifier(both("Jobs"))).run(
      turn(message("Jobs")),
    );
    expect(partly.next, partly.summary).toEqual({ kind: "done" });
    expect(partly.summary).toMatch(
      /^Changed \w+ \(library:RecordList\) in [^;]* \(already so\); "Tasks" <h1> in Main \([^)]*\): text: "Jobs"$/u,
    );
    recorded(partly);
    expect(results.at(-1)).toMatchObject({
      status: "saved",
      application: {
        entries: [
          { index: 0, outcome: "unchanged" },
          { index: 1, outcome: "changed" },
        ],
      },
    });
    expect(await h.revisions()).toBe(before + 2);
    expect(await h.headMain()).toMatch(/<h1>\s*Jobs\s*<\/h1>/u);
    expect(mutations.map((request) => request.operation)).toEqual([
      "application-write",
      "application-write",
      "application-write",
    ]);

    // The instance alone, chosen among the candidates: the slot path under its key, with no element round, as the single update it is.
    const alone = scriptedClassifier({
      kind: "edit",
      rules: [SEVERAL, count("one"), INSTANCE, ...SCRIPT.rules!.slice(1)],
    });
    const done = await controllerFor({ ...h, host }, alone).run(turn(MESSAGE));
    expect(done.next, done.summary).toEqual({ kind: "done" });
    expect(done.summary).toMatch(/^Updated ProjectsRecordList: /u);
    recorded(done);
    expect(
      ids(alone).filter((id) => id.includes("edit-") && !id.startsWith("edit-candidate-")),
    ).toEqual([
      "edit-several",
      "edit-count",
      `${h.id}-edit-slot`,
      expect.stringMatching(new RegExp(`^${h.id}-edit-value-`, "u")),
    ]);
    expect(mutations.at(-1)!.operation).toBe("catalog-instance-update");

    // A hand edit the set's update does not touch: the update merges and keeps it, and the set saves.
    const handEdit = async (from: string, to: string) => {
      const list = (await h.service.open(PROGRAM))!.head.material.modules.find((file) =>
        file.path.endsWith("/List.tsx"),
      )!;
      expect(list.source).toContain(from);
      expect(
        await h.call("source_edit", {
          files: [{ kind: "write", path: list.path, source: list.source.replace(from, to) }],
        }),
      ).toMatchObject({ status: "saved" });
      expect((await h.read()).instance.status.integrity).toBe("diverged");
    };
    await handEdit("<ConfirmedAction", "<ConfirmedAction hold");
    const diverged = await h.revisions();
    const active: Script = {
      kind: "edit",
      rules: [
        SEVERAL,
        count("two"),
        INSTANCE,
        HEADING,
        ...text("Later"),
        SCRIPT.rules![1]!,
        { q: /The value the field is set to/u, pick: /active/u },
      ],
    };
    const kept = await controllerFor({ ...h, host }, scriptedClassifier(active)).run(
      turn(`make the row action set projects active and the heading say "Later"`),
    );
    expect(kept.next, kept.summary).toEqual({ kind: "done" });
    recorded(kept);
    expect(await h.revisions()).toBe(diverged + 1);
    expect(await setTo()).toBe("active");
    expect(await h.headMain()).toMatch(/<h1>\s*Later\s*<\/h1>/u);
    expect((await h.read()).instance.status.integrity).toBe("diverged");
    expect(
      (await h.service.open(PROGRAM))!.head.material.modules.find((file) =>
        file.path.endsWith("/List.tsx"),
      )!.source,
    ).toContain("<ConfirmedAction hold");

    // A hand edit of the code the update changes: the set refuses, and its repair, which a change set cannot carry, leaves the classifier.
    await handEdit('label="Set status to &quot;active&quot;"', 'label="Activate"');
    const conflicted = await h.revisions();
    const sentBefore = mutations.length;
    const repair = await controllerFor({ ...h, host }, scriptedClassifier(both("Again"))).run(
      turn(message("Again")),
    );
    expect(repair.next, repair.summary).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        message: expect.stringMatching(
          new RegExp(
            `\\(${h.id}\\) has hand edits that change the same code as this update \\(slot rowActions\\[0\\]/value\\), so it needs a repair, which a request that changes several things cannot carry; nothing was saved$`,
            "u",
          ),
        ),
        repair: { params: { reason: "several-targets" } },
      },
    });
    expect(repair.pending).toBeUndefined();
    recorded(repair);
    expect(mutations).toHaveLength(sentBefore + 1);
    expect(await h.revisions()).toBe(conflicted);
  }, 120_000);

  it("replays a tied child value without re-asking settled choices, and rejects the question after the head moves", async () => {
    const h = await seeded();
    const tied: Script = {
      ...SCRIPT,
      rules: [
        TARGET,
        SCRIPT.rules![1]!,
        { q: /The value the field is set to/u, tie: [/archived/u, /active/u] },
      ],
    };
    const asked = await controllerFor(h, scriptedClassifier(tied)).run(turn(MESSAGE));
    expect(asked.pending).toMatchObject({
      state: { kind: "tie" },
      form: { kind: "pick", options: [{ label: "archived" }, { label: "active" }] },
    });
    recorded(asked);
    const classifier = scriptedClassifier(tied);
    const done = await controllerFor(h, classifier).run(
      reply(asked, "archived", optionKey(asked, "archived")),
    );
    expect(done.next, done.summary).toEqual({ kind: "done" });
    recorded(done);
    expect(classifier.requests).toHaveLength(1);
    expect(Object.keys(classifier.requests[0]!.questions)).toEqual([
      "review1-leftover",
      "review1-next",
    ]);
    expect((await h.read()).instance.record.fills.rowActions.items[0]).toMatchObject({
      key: "c:status",
      fills: { value: { value: "archived" } },
    });
    const stale = await controllerFor(h, classifier).run(
      reply(asked, "active", optionKey(asked, "active")),
    );
    expect(stale.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_QUESTION_STALE",
        repair: { params: { changed: "head" } },
      },
    });
    recorded(stale);
  }, 120_000);

  it("retains the exact instance mutation through gate approval and saves it only on Approve", async () => {
    let needsApproval = false;
    const assessment = {
      assessmentId: `aa2_b3:${"e".repeat(32)}` as const,
      reasons: ["review the set value"] as [string],
    };
    const h = await seeded({
      wrap: (adapter) => ({
        ...adapter,
        confirmationForPlan: () => (needsApproval ? assessment : null),
        confirmationPlan: (plan) => plan,
      }),
    });
    needsApproval = true;
    const before = await h.revisions();
    const asked = await controllerFor(h, scriptedClassifier(SCRIPT)).run(turn(MESSAGE));
    expect(asked.pending).toMatchObject({
      state: {
        kind: "instance-approval",
        operation: "catalog-instance-update",
        instanceMutation: { id: h.id, fills: { rowActions: { items: [{ key: "c:status" }] } } },
        confirmation: assessment,
      },
    });
    recorded(asked);
    expect(await h.revisions()).toBe(before);
    const classifier = scriptedClassifier(SCRIPT);
    const rejected = await controllerFor(h, classifier).run(reply(asked, "reject", "reject"));
    expect(rejected.next).toEqual({ kind: "done" });
    expect(await h.revisions()).toBe(before);
    const approved = await controllerFor(h, classifier).run(reply(asked, "approve", "approve"));
    expect(approved.next, approved.summary).toEqual({ kind: "done" });
    recorded(approved);
    expect(classifier.requests).toEqual([]);
    expect(await h.revisions()).toBe(before + 1);
  }, 120_000);

  it("refuses a value with no finite answer or hands it to Pi without changing the instance", async () => {
    const h = await seeded();
    const before = await h.revisions();
    const script: Script = {
      kind: "edit",
      rules: [TARGET, { q: /Which slot of the template instance /u, pick: /^emptyText /u }],
    };
    const message = "change the empty text";
    const refused = await controllerFor(h, scriptedClassifier(script)).run(turn(message));
    expect(refused.next, refused.summary).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_CLASSIFIER_REQUEST_UNCOVERED" },
    });
    recorded(refused);
    const handed = await controllerFor(h, scriptedClassifier(script)).run(
      turn(message, { route: "classifier-then-agent" }),
    );
    expect(handed.next).toMatchObject({
      kind: "handoff",
      prompt: expect.stringContaining("The classifier wrote nothing to the working draft"),
    });
    recorded(handed);
    // "No slot covers this" names the instance on either route.
    const none = await controllerFor(h, scriptedClassifier(NO_SLOT)).run(turn(message));
    expect(none.next, none.summary).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        message: expect.stringContaining(`(${h.id}) makes the change the request asks for`),
        repair: { params: { reason: "no-covering-slot" } },
      },
    });
    recorded(none);
    const uncovered = await controllerFor(h, scriptedClassifier(NO_SLOT)).run(
      turn(message, { route: "classifier-then-agent" }),
    );
    expect(uncovered.next).toMatchObject({
      kind: "handoff",
      prompt: expect.stringContaining(`(${h.id}) makes the change the request asks for`),
    });
    recorded(uncovered);
    expect(await h.revisions()).toBe(before);
    expect((await h.read()).instance.status.integrity).toBe("clean");
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// Element edits: one program stack for the describe. The target
// tie, the render-scope question, the unsupported shapes and the routes of a color or size write
// are in `project-classifier-controller.test.ts`.

// Each distinct project source is normalized, and its semantic facts derived, once for every stack:
// the cases of one fixture open many hosts over the same source.
const sourceKey = (source: readonly ProjectFile[]) =>
  JSON.stringify(
    source
      .filter((file) => isCanonicalProjectModulePath(file.path))
      .map((file) => [file.path, file.source]),
  );
const stackNormalized = new Map<string, ReturnType<typeof normalizeProject>>();
const normalizeStack: typeof normalizeProject = (source) => {
  const key = sourceKey(source);
  const known = stackNormalized.get(key) ?? normalizeProject(source);
  stackNormalized.set(key, known);
  return known;
};
const stackSemantic = new Map<string, ReturnType<typeof semanticOf>>();
const semanticOfStack = (files: readonly ProjectFile[]) => {
  const key = sourceKey(files);
  const known = stackSemantic.get(key) ?? semanticOf(files, normalizeStack);
  stackSemantic.set(key, known);
  return known;
};
/**
 * A project over the project's own filler. The host applies an element or collection edit, one
 * template-instance or assembly update, or a batch with the project's executor and guards, and
 * keeps the resulting source. It follows the real path in three things: a request whose basis is
 * not the current one is refused (KST_SOURCE_TARGET_STALE), as the source coordinator refuses it; a request is
 * owned from its canonical JSON, as the project adapter prepares it (`project-source-target.ts`),
 * so object keys reach the filler sorted; and a batch's refusal names its entries. It does not
 * check an assembly update's placements, keep a draft, or record invocations. `files` is the
 * accepted source it starts from (else a page of plain elements). This host has no gate:
 * `confirm` is the gate's answer to a request sent without a confirmation.
 */
function projectStack(
  options: {
    readonly files?: readonly ProjectFile[];
    readonly confirm?: (
      request: Parameters<SourceTargetToolHostV1["mutate"]>[1],
    ) => { readonly assessmentId: string; readonly reasons: readonly string[] } | undefined;
  } = {},
) {
  let files: ProjectFile[] =
    options.files === undefined
      ? [
          {
            path: "src/app.tsx",
            source:
              'import { Button } from "karst/catalog";\nexport default function App() {\n' +
              '  return <main><h1>Home</h1><button title="Save project">Save</button><Button>Archive</Button></main>;\n}\n',
          },
          PROJECT_SCHEMA,
        ]
      : [...options.files];
  let snapshot = PROJECT_SNAPSHOT;
  const filler = registeringFillRecords(
    createProjectTemplateFillerV1({
      templates: {
        library: libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      },
      currentSnapshot: () => snapshot,
      normalize: normalizeStack,
      acceptedNormProject: async () => ({
        kind: "available",
        project: await normalizeStack(files),
      }),
      history: {
        readCatalogRecords: readFixtureCatalogRecords,
        readHistoryPage: () => Promise.reject(new Error("no accepted history")),
        loadAcceptedRevision: async () =>
          ({
            kind: "loaded",
            value: { admissionConfiguration: ADMISSION },
            material: {
              source: {
                files: files.map((file) => ({ path: file.path, bytes: UTF8.encode(file.source) })),
              },
            },
          }) as never,
      },
    }),
  );
  cleanup.push(() => filler.close());
  const project = { kind: "project" as const };
  const draft = { generation: 0, dirty: false, invalidated: false };
  const basis = () => ({ kind: "project", snapshot }) as unknown as SourceTargetBasisV1;
  const at = () => ({ basis: basis(), draftBasis: basis(), draft });
  const operations: string[] = [];
  /** Every request submitted, as sent. */
  const requests: Parameters<SourceTargetToolHostV1["mutate"]>[1][] = [];
  /** The applied source becomes the accepted source of the next revision. */
  const accept = (applied: readonly ProjectFile[]): void => {
    files = applied.map(({ path, source }) => ({ path, source }));
    const revision = snapshot.revision + 1;
    const id = revision.toString(16).padStart(32, "0");
    snapshot = {
      ...snapshot,
      revision,
      accepted: { acceptedRevisionId: `apr2_b3:${id}`, acceptedRecordId: `aprr3_b3:${id}` },
    } as unknown as ProjectSnapshotV3;
  };
  /** The catalog session over the accepted source, opened once per revision. */
  let opened:
    | { readonly revision: number; readonly catalog: ReturnType<typeof filler.catalog> }
    | undefined;
  const session = async () => {
    if (opened?.revision !== snapshot.revision)
      opened = {
        revision: snapshot.revision,
        catalog: filler.catalog({ kind: "project", snapshot }),
      };
    const catalog = await opened.catalog;
    if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
    return catalog;
  };
  const host: SourceTargetToolHostV1 = {
    observe: async () => ({
      target: project,
      ...at(),
      files,
      acceptedFiles: files,
      semantic: await semanticOfStack(files),
    }),
    recover: async () => null, // An assembly read is a query of the same catalog session, as the source coordinator serves it.
    instances: async (_target, request) => ({
      ...at(),
      result: (await session()).instances(request.query) as never,
    }),
    assemblies: async (_target, request) => ({
      ...at(),
      result: (await session()).instances(request.query) as never,
    }),
    async mutate(_target, request) {
      operations.push(request.operation ?? "source");
      requests.push(request);
      const settled = { revision: 1, target: project, basis: basis(), draft, diagnostics: [] };
      const refused = (diagnostics: unknown, indexes: readonly number[] = []) =>
        ({
          ...settled,
          status: "refused",
          diagnostics,
          ...(indexes.length === 0
            ? {}
            : {
                application: { entries: indexes.map((index) => ({ index, outcome: "refused" })) },
              }),
        }) as unknown as SourceTargetResultV1;
      // The coordinator's check: a submission made against another basis than the current one saves nothing.
      if (request.basis !== undefined && canonicalJson(request.basis) !== canonicalJson(basis()))
        return {
          ...settled,
          status: "refused",
          diagnostics: [
            {
              code: "KST_SOURCE_TARGET_STALE",
              fault: "user",
              message: "The project basis moved; reread before editing",
              repair: { id: "reread-source-basis", params: { reason: "expected-hash" } },
            },
          ],
        } as unknown as SourceTargetResultV1;
      const gate = request.confirmation === undefined ? options.confirm?.(request) : undefined;
      if (gate !== undefined)
        return {
          ...settled,
          savedBasis: basis(),
          status: "confirmation-required",
          confirmation: { ...gate, operationId: request.context.invocationId },
        } as unknown as SourceTargetResultV1;
      const from = { kind: "project" as const, snapshot };
      if (
        request.operation === "catalog-instance-update" ||
        request.operation === "catalog-assembly-update"
      ) {
        const assembly = request.operation === "catalog-assembly-update";
        const id = (assembly ? request.assemblyId : request.instanceId)!;
        const query = ownCatalogInstanceUpdateQueryV1(
          JSON.parse(
            canonicalJson({
              kind: assembly ? "assembly-update" : "update",
              id,
              ...request.catalogChanges,
            }),
          ),
        );
        const result = await filler.applyInstanceUpdate({ ...from, query });
        if (result.kind !== "applied") return refused(result.diagnostics);
        accept(result.files);
        return {
          ...settled,
          basis: basis(),
          savedBasis: basis(),
          status: "saved",
          ...(assembly ? { assembly: { id } } : { instance: id }),
          ...(result.dropped === undefined ? {} : { dropped: result.dropped }),
        } as unknown as SourceTargetResultV1;
      }
      if (request.operation !== "nf-edit" && request.operation !== "application-write")
        throw new Error(`unexpected ${request.operation}`);
      const owned =
        request.operation === "application-write"
          ? ownApplicationWriteRequestV1(JSON.parse(canonicalJson(request.applicationWrite)), {
              host: true,
            })
          : undefined;
      const edit =
        owned === undefined
          ? ownSourceTargetNfEditV1(JSON.parse(canonicalJson(request.nfEdit)))
          : undefined;
      if (edit?.ok === false) return refused([edit.diagnostic]);
      // An element edit is a one-entry batch.
      const result = await filler.applyBatch({
        ...from,
        batch: { entries: owned?.operations ?? [{ kind: "nf-edit", nfEdit: edit!.edit }] },
      });
      if (result.kind === "unchanged")
        return {
          ...settled,
          status: "unchanged",
          ...(owned === undefined
            ? {}
            : {
                application: {
                  entries: owned.operations.map((_, index) => ({ index, outcome: "unchanged" })),
                },
              }),
        } as unknown as SourceTargetResultV1;
      if (result.kind !== "applied")
        return refused(
          result.diagnostics,
          owned !== undefined && result.kind === "refused" ? (result.entries ?? []) : [],
        );
      accept(result.files);
      return {
        ...settled,
        basis: basis(),
        savedBasis: basis(),
        status: "saved",
        ...(owned !== undefined
          ? {
              application: {
                entries: result.entries.map((row, index) => ({
                  index,
                  outcome: row.changed ? "changed" : "unchanged",
                })),
              },
            }
          : {}),
      } as unknown as SourceTargetResultV1;
    },
  };
  /** One turn of the controller over this host: a request, or the answer to its open question. */
  const ask = (classifier: ReturnType<typeof scriptedClassifier>, input: ClassifierTurnInput) =>
    createClassifierController({
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
      client: classifier.client,
      host: () => classifierHost(host),
      catalog: projectClassifierCatalog(() => filler),
      spellCheck: async () => false,
    }).run(input);
  const run = (script: Script, message: string, extra: Partial<ClassifierTurnInput> = {}) =>
    ask(scriptedClassifier(script), projectTurn(message, extra));
  /** Fixture steps, saved without the controller: a create set, and one catalog update. */
  const create = async (fills: readonly unknown[]): Promise<void> => {
    const result = await filler.applySet({ kind: "project", snapshot, fills: fills as never });
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    accept(result.files);
  };
  const update = async (query: unknown): Promise<void> => {
    const result = await filler.applyInstanceUpdate({
      kind: "project",
      snapshot,
      query: query as never,
    });
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    accept(result.files);
  };
  return {
    run,
    ask,
    create,
    update,
    session,
    operations,
    requests,
    files: (): readonly ProjectFile[] => files,
    source: (path = "src/app.tsx") => files.find((file) => file.path === path)!.source,
    revision: () => snapshot.revision,
  };
}

describe("element edits: set label, color and size", () => {
  const ELEMENT_MAIN =
    'import { Button, CardTitle } from "karst/catalog";\nexport default function Main() {\n' +
    '  return <main><h1>Projects</h1><button title="Save project">Save</button><CardTitle>Orders</CardTitle><Button>Archive</Button></main>;\n}\n';
  /** The second worked example. */
  const MESSAGE = 'Make the card title bigger and make it say "Welcome home!"';
  const label = (target: RegExp, text: string, rules: readonly Rule[] = []): Script => ({
    kind: "edit",
    rules: [
      ...rules,
      { q: /^Which existing collection, template instance or element/u, pick: target },
      { q: /Change the text an existing element shows/u, pick: true },
      { q: /which phrase of the request is the new text/u, pick: JSON.stringify(text) },
    ],
  });
  /** One step bigger, of the text or of the element itself. */
  const bigger = (role: "text" | "element"): readonly Rule[] => [
    { q: /Make an existing element, or its text, bigger or smaller/u, pick: true },
    { q: /what does it resize/u, pick: role },
    { q: /which way\?$/u, pick: "bigger" },
    { q: /by how much\?$/u, pick: "one" },
  ];
  /** A background color by its option keys. */
  const background = (target: RegExp, hue: string, shade: string): Script => ({
    kind: "edit",
    rules: [
      { q: /^Which existing collection, template instance or element/u, pick: target },
      { q: /Change the color of an existing element's background, text or border/u, pick: true },
      { q: /which part of the element gets the new color/u, pick: "background" },
      { q: /which color does it ask for/u, pick: hue },
      { q: /how light or dark is the color it asks for/u, pick: shade },
    ],
  });
  const EDIT_ROUND_IDS = [
    "edit-target",
    "edit-cap-label",
    "edit-label-text",
    "edit-cap-prop",
    "edit-cap-color",
    "edit-color-role",
    "edit-color-hue",
    "edit-color-shade",
    "edit-color-word",
    "edit-cap-size",
    "edit-size-role",
    "edit-size-direction",
    "edit-size-amount",
    "edit-cap-visibility",
    "edit-visibility-way",
    "edit-cap-remove",
    "edit-cap-move",
    "edit-leftover",
  ];
  const HEADING = /^JSX element <h1> /u;
  const assessment = {
    assessmentId: `aa2_b3:${"e".repeat(32)}` as const,
    reasons: ["review the heading"] as [string],
  };
  let needsApproval = false;
  let h: Harness;
  beforeAll(async () => {
    h = await harness({
      wrap: (adapter) => ({
        ...adapter,
        confirmationForPlan: () => (needsApproval ? assessment : null),
        confirmationPlan: (plan) => plan,
      }),
    });
    expect(
      await h.call("source_edit", { files: [{ kind: "write", path: MAIN, source: ELEMENT_MAIN }] }),
    ).toMatchObject({ status: "saved" });
  }, 120_000);
  const edited = (requests: readonly Sent[], id: string) =>
    requests.find((request) => request.questions[id] !== undefined)!.questions[id]!;
  // Two or three chosen things. A thing is named by its tag, whatever earlier tests left as its text.
  const SEVERAL: Rule = {
    q: /^Does the latest request ask to change more than one existing thing/u,
    pick: true,
  };
  const count = (pick: string): Rule => ({ q: /^How many existing things/u, pick });
  const about = (tag: string) => `[\\s\\S]*The thing: the element [^\\n]*<${tag}> `;
  const chosen = (tag: string): Rule => ({
    q: new RegExp(
      `^Does the latest request ask to change this existing thing\\?${about(tag)}`,
      "u",
    ),
    pick: true,
  });
  /** A thing's own text change: each of its questions names it. */
  const says = (tag: string, phrase: string): readonly Rule[] => [
    { q: new RegExp(`Change the text an existing element shows${about(tag)}`, "u"), pick: true },
    {
      q: new RegExp(`which phrase of the request is the new text${about(tag)}`, "u"),
      pick: JSON.stringify(phrase),
    },
  ];
  const CONTENT: Rule = {
    q: /Which of the element's texts does it change/u,
    pick: /^The text written inside the element/u,
  };
  /** The operations submitted, around the real host. */
  const operations = () => {
    const mutations: string[] = [];
    const host: SourceTargetToolHostV1 = {
      ...h.host,
      mutate: async (at, request) => {
        mutations.push(request.operation ?? "source");
        return h.host.mutate(at, request);
      },
    };
    return { host, mutations };
  };

  it("sets a card title's text to the exact quoted phrase and its text one size bigger in one save; a program target offers no application element", async () => {
    const before = await h.revisions();
    const mutations: string[] = [];
    const host: SourceTargetToolHostV1 = {
      ...h.host,
      mutate: async (target, request) => {
        mutations.push(request.operation ?? "source");
        return h.host.mutate(target, request);
      },
    };
    const classifier = scriptedClassifier(
      label(/^JSX element <CardTitle> /u, "Welcome home!", bigger("text")),
    );
    const done = await controllerFor({ ...h, host }, classifier).run(turn(MESSAGE));
    expect(done.next, done.summary).toEqual({ kind: "done" });
    expect(done.summary).toBe(
      `Changed "Orders" <CardTitle> in Main (${MAIN}): text: "Welcome home!", text size: 1 step bigger (class text-xl leading-none)`,
    );
    recorded(done);
    expect(mutations).toEqual(["nf-edit"]);
    expect(await h.revisions()).toBe(before + 1);
    // The size steps from the class CardTitle applies itself, whose line height is kept after it; both changes are in the one saved revision.
    expect(await h.headMain()).toMatch(
      /<CardTitle class="text-xl leading-none">\s*Welcome home!\s*<\/CardTitle>/u,
    );
    expect(await h.draftMain()).toBe(await h.headMain());
    // The edit round is one request after round 1; the quoted phrase is the first, exact option.
    expect(classifier.requests.map((request) => Object.keys(request.questions)).slice(-2)).toEqual([
      EDIT_ROUND_IDS,
      ["review1-leftover", "review1-next"],
    ]);
    expect(edited(classifier.requests, "edit-label-text").criteria!.s0).toBe('"Welcome home!"');
    expect(classifier.requests.at(-2)!.state).toMatchObject({
      changes: [
        expect.stringContaining("Change the text"),
        expect.stringContaining("Set a number"),
        expect.stringContaining("Change the color"),
        expect.stringContaining("bigger or smaller"),
        expect.stringContaining("Hide an existing element"),
        expect.stringContaining("Remove an existing element"),
        expect.stringContaining("Move an existing element"),
      ],
    });
    expect(classifier.requests.at(-2)!.state).not.toHaveProperty("building_blocks");
    // The observation holds the application's elements; the target writes only its own modules, so none is an option.
    const observed = await h.host.observe(target, SESSION, "draft");
    expect(
      observed.semantic!.rows.some(
        (row) => row.row.kind === "element" && row.coverage.path === "src/banner-template.tsx",
      ),
    ).toBe(true);
    const options = Object.entries(edited(classifier.requests, "edit-target").criteria!).filter(
      ([key]) => key !== "none",
    );
    expect(options.length).toBeGreaterThan(0);
    for (const [, criterion] of options)
      expect(criterion).toMatch(
        new RegExp(`^JSX element <\\w+> in karst-programs/${PROGRAM}/`, "u"),
      );
  }, 120_000);

  it("an element inside an edited element: the container and its heading, picked by the user, are saved together", async () => {
    const before = await h.revisions();
    const script: Script = {
      kind: "edit",
      rules: [
        SEVERAL,
        count("two"),
        chosen("main"),
        chosen("h1"),
        {
          q: new RegExp(
            `Change the color of an existing element's background, text or border${about("main")}`,
            "u",
          ),
          pick: true,
        },
        { q: /which part of the element gets the new color/u, pick: "background" },
        { q: /which color does it ask for/u, pick: "red" },
        { q: /how light or dark is the color it asks for/u, pick: "mid" },
        ...says("h1", "Inside"),
      ],
    };
    const message = 'make the page background red and the heading say "Inside"';
    // One of the two is inside the other, so the user says which things change.
    const asked = await controllerFor(h, scriptedClassifier(script)).run(turn(message));
    expect(asked.pending, asked.summary).toMatchObject({
      form: { kind: "input", step: "targets" },
      state: { kind: "edit-targets" },
    });
    recorded(asked);
    const offered = (asked.pending!.state as unknown as { readonly offered: readonly string[] })
      .offered;
    expect(offered).toHaveLength(2);
    const { host, mutations } = operations();
    const done = await controllerFor({ ...h, host }, scriptedClassifier(script)).run(
      reply(asked, "both", { value: { targets: [...offered] } }),
    );
    expect(done.next, done.summary).toEqual({ kind: "done" });
    recorded(done);
    expect(mutations).toEqual(["application-write"]);
    expect(await h.revisions()).toBe(before + 1);
    expect(await h.headMain()).toMatch(/<main class="bg-red-500">\s*<h1>\s*Inside\s*<\/h1>/u);
  }, 120_000);

  it("one approval covers a change set across a restart: Reject saves nothing, Approve saves the set once, a moved head is stale", async () => {
    needsApproval = true;
    try {
      const before = await h.revisions();
      const script: Script = {
        kind: "edit",
        rules: [
          SEVERAL,
          count("two"),
          chosen("h1"),
          chosen("button"),
          ...says("h1", "Approved set"),
          ...says("button", "Approved too"),
          CONTENT,
        ],
      };
      const asked = await controllerFor(h, scriptedClassifier(script)).run(
        turn('make the heading say "Approved set" and the save button say "Approved too"'),
      );
      expect(asked.next, asked.summary).toEqual({ kind: "pending" });
      expect(asked.pending).toMatchObject({
        question: "Approve these changes?",
        form: { kind: "confirm", summary: "review the heading" },
        state: {
          kind: "set-approval",
          confirmation: assessment,
          entries: [
            {
              kind: "nf-edit",
              nfEdit: {
                operations: [
                  { kind: "jsx.content.set", content: { kind: "text", text: "Approved set" } },
                ],
              },
            },
            {
              kind: "nf-edit",
              nfEdit: {
                operations: [
                  { kind: "jsx.content.set", content: { kind: "text", text: "Approved too" } },
                ],
              },
            },
          ],
        },
      });
      recorded(asked);
      expect(await h.revisions()).toBe(before);
      // A restart between asking and answering: each answer goes to a new controller, which has only the record.
      const classifier = scriptedClassifier({});
      const rejected = await controllerFor(h, classifier).run(reply(asked, "reject", "reject"));
      expect([rejected.next, rejected.summary]).toEqual([
        { kind: "done" },
        "Rejected; nothing was saved",
      ]);
      expect(await h.revisions()).toBe(before);
      const { host, mutations } = operations();
      const approved = await controllerFor({ ...h, host }, classifier).run(
        reply(asked, "approve", "approve"),
      );
      expect(approved.next, approved.summary).toEqual({ kind: "done" });
      recorded(approved);
      expect(classifier.requests).toEqual([]);
      expect(mutations).toEqual(["application-write"]);
      expect(await h.revisions()).toBe(before + 1);
      expect(await h.headMain()).toMatch(
        /<h1>\s*Approved set\s*<\/h1>\s*<button title="[^"]*">\s*Approved too\s*<\/button>/u,
      );
      const stale = await controllerFor(h, classifier).run(reply(asked, "approve", "approve"));
      expect(stale.next).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_CLASSIFIER_QUESTION_STALE",
          repair: { params: { changed: "head" } },
        },
      });
      expect(await h.revisions()).toBe(before + 1);
    } finally {
      needsApproval = false;
    }
  }, 120_000);

  it("saves two elements, and three, of a project target as one change set each, read back from the saved source; a set already as asked saves nothing", async () => {
    const p = projectStack();
    const two: Script = {
      kind: "edit",
      rules: [
        SEVERAL,
        count("two"),
        chosen("h1"),
        chosen("button"),
        ...says("h1", "Alpha"),
        ...says("button", "Beta"),
        CONTENT,
      ],
    };
    const message = 'make the heading say "Alpha" and the save button say "Beta"';
    const done = await p.run(two, message);
    expect(done.next, done.summary).toEqual({ kind: "done" });
    expect(done.summary).toBe(
      'Changed "Home" <h1> in App (src/app.tsx): text: "Alpha"; "Save" <button> in App (src/app.tsx): text: "Beta"',
    );
    recorded(done);
    expect(p.source()).toMatch(
      /<h1>\s*Alpha\s*<\/h1>\s*<button title="Save project">\s*Beta\s*<\/button>/u,
    );
    expect(p.revision()).toBe(PROJECT_SNAPSHOT.revision + 1);
    // The same request again: every entry is as asked, and the project is not saved.
    const same = await p.run(two, message);
    expect([same.next, same.summary]).toEqual([
      { kind: "done" },
      "Every one of these already has what the request asks for; nothing was changed",
    ]);
    expect(p.revision()).toBe(PROJECT_SNAPSHOT.revision + 1);
    // Three things, one of them a catalog component.
    const three: Script = {
      kind: "edit",
      rules: [
        SEVERAL,
        count("three"),
        chosen("h1"),
        chosen("button"),
        chosen("Button"),
        ...says("h1", "Gamma"),
        ...says("button", "Delta"),
        ...says("Button", "Epsilon"),
        CONTENT,
      ],
    };
    const all = await p.run(
      three,
      'make the heading say "Gamma", the save button say "Delta" and the archive button say "Epsilon"',
    );
    expect(all.next, all.summary).toEqual({ kind: "done" });
    recorded(all);
    expect(p.source()).toMatch(
      /<h1>\s*Gamma\s*<\/h1>\s*<button title="Save project">\s*Delta\s*<\/button>\s*<Button>\s*Epsilon\s*<\/Button>/u,
    );
    expect(p.revision()).toBe(PROJECT_SNAPSHOT.revision + 2);
    expect(p.operations).toEqual(["application-write", "application-write", "application-write"]);
  }, 120_000);

  it("saves a label on a project target, on a literal content and on a string-literal property, and a color with a size in one edit", async () => {
    const { run, source, revision } = projectStack();

    const content = await run(label(HEADING, "Welcome home!"), MESSAGE);
    expect(content.next, content.summary).toEqual({ kind: "done" });
    recorded(content);
    expect(source()).toMatch(/<h1>\s*Welcome home!\s*<\/h1>/u);
    const property = await run(
      label(/^JSX element <button> /u, "Store it", [
        { q: /Which of the element's texts does it change/u, pick: /^The property title/u },
      ]),
      'change the hint of the save button to "Store it"',
    );
    expect(property.next, property.summary).toEqual({ kind: "done" });
    recorded(property);
    expect(source()).toMatch(/<button title="Store it">\s*Save\s*<\/button>/u);
    // The value the element already has changes nothing.
    const same = await run(label(HEADING, "Welcome home!"), MESSAGE);
    expect([same.next, same.summary]).toEqual([
      { kind: "done" },
      "The element already has that value; nothing was changed",
    ]);
    // A text the NF operation does not take (KST_EDIT_OPERATION_REFUSED) is outside the classifier: Pi's on classifier-then-agent, a refusal on classifier-only.
    const comment = 'make the heading say "a /** b"';
    const handed = await run(label(HEADING, "a /** b"), comment, {
      route: "classifier-then-agent",
    });
    expect(handed.next, handed.summary).toMatchObject({
      kind: "handoff",
      prompt: expect.stringContaining(
        '(unsupported-target); the host cannot make this change to the element "Welcome home!" <h1> in App (src/app.tsx): ',
      ),
    });
    recorded(handed);
    expect((await run(label(HEADING, "a /** b"), comment)).next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "unsupported-target" } },
      },
    });
    expect(source()).toMatch(/<h1>\s*Welcome home!\s*<\/h1>/u);
    expect(revision()).toBe(PROJECT_SNAPSHOT.revision + 2);
    // A theme color and the element one size bigger: one edit of two properties. Button's `destructive` variant is a tint
    // (`bg-destructive/12`), not the theme color itself, so the color is a class and the size the size variant.
    const styled = await run(
      {
        kind: "edit",
        rules: [
          ...background(/^JSX element <Button> /u, "theme-destructive", "same").rules!,
          ...bigger("element"),
        ],
      },
      "make the Archive button destructive and bigger",
    );
    expect([styled.next, styled.summary]).toEqual([
      { kind: "done" },
      'Changed "Archive" <Button> in App (src/app.tsx): background color: the theme color destructive (class bg-destructive hover:bg-destructive/85), element size: 1 step bigger (size="lg"). The text color is unchanged, so check that it still reads well on the new background.',
    ]);
    recorded(styled);
    expect(source()).toMatch(
      /<Button class="bg-destructive hover:bg-destructive\/85" size="lg">\s*Archive\s*<\/Button>/u,
    );
    expect(revision()).toBe(PROJECT_SNAPSHOT.revision + 3);
  }, 120_000);

  it("removes an element of a project target through the host's check, and a removal the check refuses leaves the classifier before the review", async () => {
    const p = projectStack({
      files: [
        {
          path: "src/app.tsx",
          source:
            "export default function App() {\n" +
            '  return <main><p>Hello <b>big</b> world</p><button title="Save project">Save</button></main>;\n}\n',
        },
        PROJECT_SCHEMA,
      ],
    });
    const remove = (target: RegExp): Script => ({
      kind: "edit",
      rules: [
        { q: /^Which existing collection, template instance or element/u, pick: target },
        {
          q: /Remove an existing element from the code, with everything written inside it/u,
          pick: true,
        },
      ],
    });
    const classifier = scriptedClassifier(remove(/^JSX element <button> /u));
    const done = await p.ask(classifier, projectTurn("remove the save button"));
    expect([done.next, done.summary]).toEqual([
      { kind: "done" },
      'Changed "Save" <button> in App (src/app.tsx): removed',
    ]);
    recorded(done);
    expect(p.source()).toMatch(/<main>\s*<p>\s*Hello <b>\s*big\s*<\/b> world\s*<\/p>\s*<\/main>/u);
    expect(p.revision()).toBe(PROJECT_SNAPSHOT.revision + 1);
    expect(p.requests.map((request) => request.nfEdit)).toEqual([
      {
        operations: [
          {
            kind: "jsx.remove",
            target: expect.objectContaining({ kind: "node", path: "src/app.tsx" }),
          },
        ],
      },
    ]);
    // The classifier's built requests: the kind and the round name removing, and the review reads the removal.
    expect(classifier.requests[0]!.questions.q1!.criteria!.edit).toContain(
      "removes, moves or hides an existing element",
    );
    expect(Object.keys(classifier.requests.at(-2)!.questions)).toEqual(EDIT_ROUND_IDS);
    expect(classifier.requests.at(-2)!.questions["edit-cap-remove"]!.instructions).toContain(
      "Remove an existing element from the code, with everything written inside it (hiding it keeps it in the code; moving it keeps it elsewhere)",
    );
    expect(classifier.requests.at(-1)!.state).toMatchObject({
      built: [
        'change "Save" <button> in App (src/app.tsx)',
        "  remove the element and everything written inside it",
      ],
    });
    // Taking <b> out would join the texts around it: the executor's typed refusal, foreseen by the check.
    const joined = scriptedClassifier(remove(/^JSX element <b> /u));
    const handed = await p.ask(
      joined,
      projectTurn("remove the bold word", { route: "classifier-then-agent" }),
    );
    expect(handed.next).toMatchObject({
      kind: "handoff",
      prompt: expect.stringMatching(
        /\(unsupported-target\); the host cannot make this change to the element "big" <b> in App \(src\/app\.tsx\): taking it out would join the text around it into one/u,
      ),
    });
    recorded(handed);
    expect(joined.requests.flatMap((request) => Object.keys(request.questions))).not.toContain(
      "review1-leftover",
    );
    expect([p.operations, p.revision()]).toEqual([["nf-edit"], PROJECT_SNAPSHOT.revision + 1]);
  }, 120_000);

  it("hides and shows on a project target: the hidden attribute on an HTML element, class hidden on a catalog Button, and a display class with variants refused", async () => {
    const p = projectStack({
      files: [
        {
          path: "src/app.tsx",
          source:
            'import { Button } from "karst/catalog";\nexport default function App() {\n' +
            '  return <main><section class="flex gap-2">Debug</section><Button class="px-8">Export</Button><div class="hidden md:flex">Toolbar</div></main>;\n}\n',
        },
        PROJECT_SCHEMA,
      ],
    });
    const visibility = (target: RegExp, way: "hide" | "show"): Script => ({
      kind: "edit",
      rules: [
        { q: /^Which existing collection, template instance or element/u, pick: target },
        {
          q: /^Does the latest request ask for this change to something that already exists: Hide an existing element/u,
          pick: true,
        },
        { q: /which of the two\?$/u, pick: way },
      ],
    });
    const section = await p.run(
      visibility(/^JSX element <section> /u, "hide"),
      "hide the debug section",
    );
    expect([section.next, section.summary]).toEqual([
      { kind: "done" },
      'Changed "Debug" <section> in App (src/app.tsx): hide (hidden attribute)',
    ]);
    recorded(section);
    expect(p.source()).toMatch(/<section class="flex gap-2" hidden>\s*Debug\s*<\/section>/u);
    const button = await p.run(
      visibility(/^JSX element <Button> /u, "hide"),
      "hide the Export button",
    );
    expect([button.next, button.summary]).toEqual([
      { kind: "done" },
      'Changed "Export" <Button> in App (src/app.tsx): hide (class hidden)',
    ]);
    expect(p.source()).toMatch(/<Button class="px-8 hidden">\s*Export\s*<\/Button>/u);
    const shown = await p.run(
      visibility(/^JSX element <section> /u, "show"),
      "show the debug section again",
    );
    expect([shown.next, shown.summary]).toEqual([
      { kind: "done" },
      'Changed "Debug" <section> in App (src/app.tsx): show (removes the hidden attribute)',
    ]);
    expect(p.source()).toMatch(/<section class="flex gap-2">\s*Debug\s*<\/section>/u);
    expect(p.revision()).toBe(PROJECT_SNAPSHOT.revision + 3);
    // `md:flex` would show the toolbar on wider screens whatever hide writes: nothing is checked or saved.
    const toolbar = await p.run(visibility(/^JSX element <div> /u, "hide"), "hide the toolbar");
    expect(toolbar.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "unsupported-target" } },
        message: expect.stringContaining(
          "its class md:flex sets how it displays under md, so whether it shows there cannot be read from its source",
        ),
      },
    });
    recorded(toolbar);
    expect([p.operations, p.revision()]).toEqual([
      ["nf-edit", "nf-edit", "nf-edit"],
      PROJECT_SNAPSHOT.revision + 3,
    ]);
  }, 120_000);

  it("changes a constant's value and a signal's start value of a project target through the host's check, and says what the running page does", async () => {
    const p = projectStack({
      files: [
        {
          path: "src/app.tsx",
          source:
            'import { createSignal } from "solid-js";\nconst PAGE_SIZE = 20;\nexport default function App() {\n' +
            "  const [count, setCount] = createSignal(0);\n  return <main><p>{PAGE_SIZE} per page</p><button onClick={() => setCount(count() + 1)}>{count()}</button></main>;\n}\n",
        },
        PROJECT_SCHEMA,
      ],
    });
    const value = (target: RegExp, number: number): Script => ({
      kind: "edit",
      rules: [
        { q: /^Which existing collection, template instance or element/u, pick: target },
        {
          q: /^If the latest request changes a value written in the code/u,
          pick: new RegExp(`^The number ${number}$`, "u"),
        },
      ],
    });
    const classifier = scriptedClassifier(value(/^The constant PAGE_SIZE /u, 50));
    const asked = await p.ask(classifier, projectTurn("make the page size 50"));
    recorded(asked);
    // A module-level constant asks for every place that reads it, after the host's check and the review.
    expect(asked.pending!.question).toBe(
      "The constant PAGE_SIZE in src/app.tsx is set to 20. It is written outside any component, and 1 place reads it. " +
        "This change (value: 50) applies to every place that reads it. Change all, or leave it?",
    );
    expect(classifier.requests.at(-1)!.state).toMatchObject({
      built: ["change PAGE_SIZE = 20 in src/app.tsx", "  value: 50"],
    });
    expect(p.operations).toEqual([]);
    const saved = await p.ask(
      scriptedClassifier({ kind: "answer" }),
      projectReply(asked, "Answered", "all"),
    );
    expect([saved.next, saved.summary]).toEqual([
      { kind: "done" },
      "Changed PAGE_SIZE in src/app.tsx from 20 to 50",
    ]);
    recorded(saved);
    expect(p.requests.map((request) => request.nfEdit)).toEqual([
      {
        operations: [
          {
            kind: "expression.replace",
            source: "50",
            target: expect.objectContaining({ kind: "node", path: "src/app.tsx" }),
          },
        ],
        scope: "all",
      },
    ]);
    expect(p.source()).toContain("const PAGE_SIZE = 50;");
    expect(p.revision()).toBe(PROJECT_SNAPSHOT.revision + 1);
    // The signal's start value on an ESM project, in a component that renders once: no question, and the result says the new value applies from its next start.
    const done = await p.run(value(/^The signal count, setCount /u, 5), "start the counter at 5");
    expect([done.next, done.summary]).toEqual([
      { kind: "done" },
      "Changed the start value of count, setCount in App (src/app.tsx) from 0 to 5. " +
        "The new value applies when App next starts; a App already on the page may keep its current value until then.",
    ]);
    recorded(done);
    expect(p.source()).toContain("createSignal(5)");
    expect(p.requests.at(-1)!.nfEdit).toEqual({
      operations: [
        {
          kind: "expression.replace",
          source: "5",
          target: expect.objectContaining({ kind: "node", path: "src/app.tsx" }),
        },
      ],
    });
    expect(p.revision()).toBe(PROJECT_SNAPSHOT.revision + 2);
  }, 120_000);

  it("checks a set's removals together before the review: each alone keeps a text on one side, both together would join the texts around them", async () => {
    const p = projectStack({
      files: [
        {
          path: "src/app.tsx",
          source:
            "export default function App() {\n" +
            "  return <main><p>Hello <b>bold</b><i>slanted</i> world</p></main>;\n}\n",
        },
        PROJECT_SCHEMA,
      ],
    });
    const removes = (tag: string): Rule => ({
      q: new RegExp(`Remove an existing element${about(tag)}`, "u"),
      pick: true,
    });
    const classifier = scriptedClassifier({
      kind: "edit",
      rules: [SEVERAL, count("two"), chosen("b"), chosen("i"), removes("b"), removes("i")],
    });
    const handed = await p.ask(
      classifier,
      projectTurn("remove the bold and the slanted words", { route: "classifier-then-agent" }),
    );
    expect(handed.next).toMatchObject({
      kind: "handoff",
      prompt: expect.stringMatching(
        /\(unsupported-target\); the host cannot make this change to the element "slanted" <i> in App \(src\/app\.tsx\): taking it out would join the text around it into one/u,
      ),
    });
    recorded(handed);
    expect(classifier.requests.flatMap((request) => Object.keys(request.questions))).not.toContain(
      "review1-leftover",
    );
    expect([p.operations, p.revision()]).toEqual([[], PROJECT_SNAPSHOT.revision]);
  }, 120_000);

  // Move: <p> reads a module declaration nothing else reads; <b> reads a local of App.
  const MOVE_FILES = [
    {
      path: "src/app.tsx",
      source:
        'import { Panel } from "./parts";\nconst greeting = "Hi there";\nexport default function App() {\n' +
        '  const label = "Local";\n  return <main><h1>Title</h1><button>Save</button><section><h2>Side</h2></section><ul><li>One</li></ul><p>{greeting}</p><b>{label}</b><Panel /></main>;\n}\n',
    },
    {
      path: "src/parts.tsx",
      source: "export function Panel() {\n  return <div><span>Panel text</span></div>;\n}\n",
    },
    PROJECT_SCHEMA,
  ];
  /** A move of the element whose target option matches `target`: to `position` among its parent's children, or into `into` at `at`. */
  const move = (target: RegExp, position: RegExp | string, into?: RegExp, at?: RegExp): Script => ({
    kind: "edit",
    rules: [
      { q: /^Which existing collection, template instance or element/u, pick: target },
      { q: /Move an existing element to another place/u, pick: true },
      { q: /holds \(see parent\)\. Where does it go\?$/u, pick: position },
      ...(into === undefined ? [] : [{ q: /Which element does it go into\?$/u, pick: into }]),
      ...(at === undefined ? [] : [{ q: /Where in it does it go\?$/u, pick: at }]),
    ],
  });
  const FRESH =
    "It is rebuilt in its new place, so state it holds itself, such as an open menu, starts fresh.";

  it("moves an element among its parent's children, into another parent, and to another module with the declaration only it reads", async () => {
    const p = projectStack({ files: MOVE_FILES });
    const SAVE = /^JSX element <button> /u;
    const reordered = await p.run(
      move(SAVE, /^Right before "Title" <h1> /u),
      "move the save button above the title",
    );
    expect([reordered.next, reordered.summary]).toEqual([
      { kind: "done" },
      'Changed "Save" <button> in App (src/app.tsx): moved to right before "Title" <h1> in App (src/app.tsx)',
    ]);
    recorded(reordered);
    expect(p.source()).toMatch(/<main>\s*<button>\s*Save\s*<\/button>\s*<h1>\s*Title\s*<\/h1>/u);
    const into = await p.run(
      move(SAVE, "elsewhere", /^JSX element <section> /u, /^Right after "Side" <h2> /u),
      "move the save button under the side heading",
    );
    expect([into.next, into.summary]).toEqual([
      { kind: "done" },
      `Changed "Save" <button> in App (src/app.tsx): moved into "Side" <section> in App (src/app.tsx), right after "Side" <h2> in App (src/app.tsx). ${FRESH}`,
    ]);
    recorded(into);
    expect(p.source()).toMatch(
      /<section>\s*<h2>\s*Side\s*<\/h2>\s*<button>\s*Save\s*<\/button>\s*<\/section>/u,
    );
    expect(p.revision()).toBe(PROJECT_SNAPSHOT.revision + 2);
    // Where it already is: the check finds nothing to change, and nothing is saved.
    const same = await p.run(
      move(SAVE, /^Right after "Side" <h2> /u),
      "move the save button after the side heading",
    );
    expect([same.next, same.summary]).toEqual([
      { kind: "done" },
      "The element is already there; nothing was changed",
    ]);
    expect([p.operations.length, p.revision()]).toEqual([2, PROJECT_SNAPSHOT.revision + 2]);
    // To another module: greeting goes with it, and the review read that before the save.
    const classifier = scriptedClassifier(
      move(/^JSX element <p> /u, "elsewhere", /^JSX element <div> /u, /^At the end/u),
    );
    const across = await p.ask(classifier, projectTurn("move the greeting into the panel"));
    const carried =
      "greeting moves with it from src/app.tsx to src/parts.tsx, since nothing else reads it.";
    expect([across.next, across.summary]).toEqual([
      { kind: "done" },
      `Changed <p> in App (src/app.tsx): moved into "Panel text" <div> in Panel (src/parts.tsx), at its end. ${FRESH} ${carried}`,
    ]);
    recorded(across);
    expect(classifier.requests.at(-1)!.state).toMatchObject({
      built: expect.arrayContaining([`  note: ${carried}`]),
    });
    expect(p.source("src/parts.tsx")).toMatch(/const greeting = "Hi there"/u);
    expect(p.source("src/parts.tsx")).toMatch(
      /<span>\s*Panel text\s*<\/span>\s*<p>\s*\{greeting\}\s*<\/p>\s*<\/div>/u,
    );
    expect(p.source()).not.toMatch(/greeting/u);
    expect(p.revision()).toBe(PROJECT_SNAPSHOT.revision + 3);
  }, 120_000);

  it("says what a set's move does with a declaration as the batch runs it: removing its other reader moves it instead of exporting it", async () => {
    const p = projectStack({
      files: [
        {
          path: "src/app.tsx",
          source:
            'import { Panel } from "./parts";\nconst greeting = "Hi there";\nexport default function App() {\n' +
            "  return <main><h1>{greeting}</h1><p>{greeting}</p><Panel /></main>;\n}\n",
        },
        MOVE_FILES[1]!,
        PROJECT_SCHEMA,
      ],
    });
    const of = (text: string) => new RegExp(`${text}${about("p")}`, "u");
    const classifier = scriptedClassifier({
      kind: "edit",
      rules: [
        SEVERAL,
        count("two"),
        chosen("h1"),
        chosen("p"),
        { q: new RegExp(`Remove an existing element${about("h1")}`, "u"), pick: true },
        { q: of("Move an existing element to another place"), pick: true },
        { q: of("Where does it go\\?"), pick: "elsewhere" },
        { q: of("Which element does it go into\\?"), pick: /^JSX element <div> / },
        { q: of("Where in it does it go\\?"), pick: /^At the end/u },
      ],
    });
    const done = await p.ask(
      classifier,
      projectTurn("remove the heading and move the greeting into the panel"),
    );
    expect(done.next, done.summary).toEqual({ kind: "done" });
    expect(done.summary).toContain(
      "greeting moves with it from src/app.tsx to src/parts.tsx, since nothing else reads it.",
    );
    recorded(done);
    expect(p.operations).toEqual(["application-write"]);
    expect(p.source("src/parts.tsx")).toMatch(/const greeting = "Hi there"/u);
    expect(p.source()).not.toMatch(/greeting/u);
  }, 120_000);

  it("refuses a move HTML nesting does not allow before the check, and hands off a move whose read would lose its binding before the review", async () => {
    const p = projectStack({ files: MOVE_FILES });
    const nested = await p.run(
      move(/^JSX element <li> /u, "elsewhere", /^JSX element <section> /u),
      "move the list item into the side section",
    );
    expect(nested.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "unsupported-target" } },
        message: expect.stringContaining(
          'the move does not apply to the element "One" <li> in App (src/app.tsx): HTML does not allow it there: ',
        ),
      },
    });
    recorded(nested);
    const classifier = scriptedClassifier(
      move(/^JSX element <b> /u, "elsewhere", /^JSX element <div> /u, /^At the end/u),
    );
    const handed = await p.ask(
      classifier,
      projectTurn("move the bold label into the panel", { route: "classifier-then-agent" }),
    );
    expect(handed.next).toMatchObject({
      kind: "handoff",
      prompt: expect.stringContaining(
        "(unsupported-target); the host cannot make this change to the element <b> in App (src/app.tsx): " +
          "it reads a name that would mean something else, or nothing, in its new place; nothing was saved",
      ),
    });
    recorded(handed);
    expect(classifier.requests.flatMap((request) => Object.keys(request.questions))).not.toContain(
      "review1-leftover",
    );
    expect([p.operations, p.revision()]).toEqual([[], PROJECT_SNAPSHOT.revision]);
  }, 120_000);
});

// RouteParam placement first

describe("RouteParam placement first", () => {
  const literal = (value: string) => ({ kind: "literal" as const, value });
  const schema = {
    path: "src/schema.ts",
    source: `import { collection } from "karst/db";
export const Projects = collection("projects", { title: { type: "text", required: true } });
export const Tasks = collection("tasks", { title: { type: "text", required: true }, project: { type: "relationship", collection: "projects", required: true } });
`,
  };
  const base = (): ProjectFile[] => [routedProject(["/"])[0]!, schema];
  const MESSAGE = "a tasks page under each project showing the project";
  const SCRIPT: Script = {
    members: ["RouteParam"],
    rules: [
      {
        q: /If the request asks for RouteParam \(it reads a URL parameter.*where does it go\?/u,
        pick: /^A new page under \/projects\/:id,/u,
      },
      { q: /If the request asks for RouteParam on a new page: which phrase/u, pick: '"tasks"' },
      {
        q: /Which item does the request ask for at content\[0\], or end\?/u,
        pick: /^RecordDetail/u,
      },
      {
        q: /with RecordDetail as content\[0\]: The collection whose record is shown/u,
        pick: '"projects"',
      },
    ],
  };

  it("with a RecordPage at /projects/:id, places a sibling page /projects/:id/tasks and fixes name to id", async () => {
    // A real RecordPage at its derived /projects/:id.
    const seed = projectHarness(base());
    const seeded = await seed.filler.applySet({
      kind: "project",
      snapshot: PROJECT_SNAPSHOT,
      fills: [
        {
          template: { library: "RecordPage" },
          fills: {
            collection: literal("projects"),
            detail: {
              kind: "child-template",
              template: { library: "RecordDetail" },
              fills: { id: { kind: "scope-binding", name: "id" } },
            },
          },
          placement: { kind: "route", path: "src/ProjectRecord.tsx" },
        },
      ],
    });
    if (seeded.kind !== "applied") throw new Error(JSON.stringify(seeded));
    const files = seeded.files.map(({ path, source }) => ({ path, source }));
    expect(files.find((file) => file.path === "src/app.tsx")!.source).toContain(
      'path: "/projects/:id"',
    );
    const h = projectHarness(files, undefined, await semanticOf(files));
    const classifier = scriptedClassifier(SCRIPT);
    const outcome = await h.controller(classifier).run(projectTurn(MESSAGE));
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    recorded(outcome);
    // Placement is asked before any of RouteParam's slots; name is never asked.
    const questions = classifier.requests.map((request) =>
      Object.values(request.questions).map((question) => question.instructions),
    );
    const placementAt = questions.findIndex((row) =>
      row.some((text) => /RouteParam \(it reads a URL parameter/u.test(text)),
    );
    const slotsAt = questions.findIndex((row) =>
      row.some((text) => /at content\[0\], or end/u.test(text)),
    );
    expect(placementAt).toBeGreaterThanOrEqual(0);
    expect(slotsAt).toBeGreaterThan(placementAt);
    const placement =
      classifier.requests[placementAt]!.questions[
        Object.keys(classifier.requests[placementAt]!.questions).find((id) =>
          id.endsWith("-route-placement"),
        )!
      ]!;
    expect(Object.values(placement.criteria!)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Inside the existing page \w+ at \/projects\/:id$/u),
        "A new page under /projects/:id, at /projects/:id/<a URL segment the request names>",
      ]),
    );
    expect(questions.flat().some((text) => /parameter name/u.test(text))).toBe(false);
    expect(h.resolves()).toBe(0);
    expect(h.submitted).toEqual([
      [
        expect.objectContaining({
          template: { library: "RouteParam" },
          fills: expect.objectContaining({ name: literal("id") }),
          placement: {
            kind: "route",
            path: "src/tasks-route-param.tsx",
            routePath: "/projects/:id/tasks",
          },
        }),
      ],
    ]);
    expect(h.source("src/app.tsx")).toContain('path: "/projects/:id/tasks"');
    const page = h.source("src/tasks-route-param.tsx");
    expect(page).toContain("useParams");
    expect(page).toMatch(/findById\(\{ collection: "projects"/u);
    const trace = outcome.trace as Record<string, any>;
    expect(trace.interpretations).toEqual(
      expect.arrayContaining([
        "  placement: a new page at /projects/:id/tasks",
        "  name: id (the page's only URL parameter)",
      ]),
    );
  }, 120_000);

  it("a RelatedRecordList section reads RecordDetail's chosen collection, so the page lists only the project's tasks", async () => {
    const seed = projectHarness(base());
    const seeded = await seed.filler.applySet({
      kind: "project",
      snapshot: PROJECT_SNAPSHOT,
      fills: [
        {
          template: { library: "RecordPage" },
          fills: {
            collection: literal("projects"),
            detail: {
              kind: "child-template",
              template: { library: "RecordDetail" },
              fills: { id: { kind: "scope-binding", name: "id" } },
            },
          },
          placement: { kind: "route", path: "src/ProjectRecord.tsx" },
        },
      ],
    });
    if (seeded.kind !== "applied") throw new Error(JSON.stringify(seeded));
    const files = seeded.files.map(({ path, source }) => ({ path, source }));
    const h = projectHarness(files, undefined, await semanticOf(files));
    const classifier = scriptedClassifier({
      ...SCRIPT,
      rules: [
        ...SCRIPT.rules!,
        {
          q: /with RecordDetail as content\[0\]: .*at content\[0\]\/sections\[0\], or end\?/u,
          pick: /^RelatedRecordList/u,
        },
        {
          q: /with RelatedRecordList as content\[0\]\/sections\[0\]: A collection with a relationship targeting the parent/u,
          pick: '"tasks"',
        },
      ],
    });
    const outcome = await h
      .controller(classifier)
      .run(projectTurn("a tasks page under each project showing the project and its tasks"));
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    recorded(outcome);
    // The section's link field is read under RecordDetail's chosen collection, so tasks' projectId is offered.
    const parent = sent(classifier).find((question) =>
      /sections\[0\] and content\[0\]\/sections\[0\]\/relatedCollection tasks: The related record's relationship field/u.test(
        question.instructions,
      ),
    );
    expect(Object.values(parent?.criteria ?? {})).toEqual([
      expect.stringMatching(/^the field projectId /u),
    ]);
    const fill = (h.submitted[0] as readonly SourceTargetTemplateFillRequestV1[])[0]!;
    expect(fill.fills.content).toMatchObject({
      kind: "child-list",
      items: [
        {
          template: { library: "RecordDetail" },
          fills: {
            collection: literal("projects"),
            sections: {
              kind: "child-list",
              items: [
                {
                  template: { library: "RelatedRecordList" },
                  fills: {
                    relatedCollection: literal("tasks"),
                    parentField: { kind: "field-path", path: ["projectId"] },
                  },
                },
              ],
            },
          },
        },
      ],
    });
    const page = h.source("src/tasks-route-param.tsx");
    expect(page).toMatch(/collection: "tasks"/u);
    expect(page).toMatch(/projectId/u);
  }, 120_000);

  it("under a /projects layout, a tied placement is asked, and its answer places the page beside :id with the layout as parent", async () => {
    const app = {
      path: "src/app.tsx",
      source: `import { createRouter } from "@solidjs/router";
export function Home() { return <main><h1>Home</h1></main>; }
export function ProjectsLayout(props: { readonly children?: unknown }) { return <section>{props.children}</section>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/projects", component: ProjectsLayout, children: [] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }
`,
    };
    // A real RecordPage at :id under the layout row.
    const seed = projectHarness([app, schema]);
    const seeded = await seed.filler.applySet({
      kind: "project",
      snapshot: PROJECT_SNAPSHOT,
      fills: [
        {
          template: { library: "RecordPage" },
          fills: {
            collection: literal("projects"),
            detail: {
              kind: "child-template",
              template: { library: "RecordDetail" },
              fills: { id: { kind: "scope-binding", name: "id" } },
            },
          },
          placement: {
            kind: "route",
            path: "src/ProjectRecord.tsx",
            routePath: ":id",
            parent: { kind: "route", path: "src/app.tsx", fullPath: "/projects" },
          },
        },
      ],
    });
    if (seeded.kind !== "applied") throw new Error(JSON.stringify(seeded));
    const files = seeded.files.map(({ path, source }) => ({ path, source }));
    expect(files.find((file) => file.path === "src/app.tsx")!.source).toMatch(
      /path: "\/projects", component: ProjectsLayout, children: \[\{ path: ":id"/u,
    );
    const h = projectHarness(files, undefined, await semanticOf(files));
    const tied: Script = {
      ...SCRIPT,
      rules: [
        {
          q: /If the request asks for RouteParam \(it reads a URL parameter.*where does it go\?/u,
          tie: [/^A new page under \/projects\/:id,/u, /^Inside the existing page/u],
        },
        ...SCRIPT.rules!.slice(1),
      ],
    };
    const asked = await h.controller(scriptedClassifier(tied)).run(projectTurn(MESSAGE));
    expect(asked.pending, asked.summary).toMatchObject({
      question: "Which did you mean for RouteParam placement?",
      state: { kind: "tie" },
    });
    expect(optionsOf(asked).map((option) => option.label)).toEqual(
      expect.arrayContaining([
        "a new page under /projects/:id",
        expect.stringMatching(/^inside \w+ \(\/projects\/:id\)$/u),
      ]),
    );
    expect(h.submitted).toEqual([]);
    recorded(asked);
    const outcome = await h.controller(scriptedClassifier(tied)).run(
      reply(asked, "the new page", optionKey(asked, "a new page under /projects/:id"), {
        target: { kind: "project" },
      }),
    );
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    recorded(outcome);
    const fill = (h.submitted[0] as readonly SourceTargetTemplateFillRequestV1[])[0]!;
    expect(fill).toMatchObject({
      template: { library: "RouteParam" },
      fills: { name: literal("id") },
      placement: {
        kind: "route",
        routePath: ":id/tasks",
        parent: { kind: "route", path: "src/app.tsx", fullPath: "/projects" },
      },
    });
    expect(h.source("src/app.tsx")).toMatch(
      /children: \[\{ path: ":id", component: \w+, info: \{ record: "projects" \} \}, \{ path: ":id\/tasks", component: \w+ \}\]/u,
    );
  }, 120_000);

  it("with no param route, classifier-then-agent hands the construction to Pi and classifier-only refuses", async () => {
    const files = base();
    const semantic = await semanticOf(files);
    const handed = projectHarness(files, undefined, semantic);
    const classifier = scriptedClassifier(SCRIPT);
    const outcome = await handed
      .controller(classifier)
      .run(projectTurn(MESSAGE, { route: "classifier-then-agent" }));
    expect(outcome.next.kind, outcome.summary).toBe("handoff");
    expect(outcome.summary).toMatch(
      /KST_CLASSIFIER_REQUEST_UNCOVERED: Classifier request uncovered \(unfillable-slot\): "name"; RouteParam needs name: no route with URL parameters/u,
    );
    expect(
      sent(classifier).some((question) =>
        /where does it go\?|at content\[0\], or end/u.test(question.instructions),
      ),
    ).toBe(false);
    expect(handed.submitted).toEqual([]);
    const refused = await projectHarness(files, undefined, semantic)
      .controller(scriptedClassifier(SCRIPT))
      .run(projectTurn(MESSAGE));
    expect(refused.next).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_CLASSIFIER_REQUEST_UNCOVERED",
        repair: { params: { reason: "unfillable-slot", part: "name" } },
      },
    });
    recorded(refused);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// Rows and conditions

describe("rows and conditions", () => {
  it("rows: a DataSource's RowsEach grid shows each title and edits its status inline", async () => {
    const h = await harness({
      exports: new Set(["DataSource", "RowsEach", "FieldValue", "InlineEditField"]),
    });
    const classifier = scriptedClassifier({
      members: ["DataSource of projects"],
      rules: [
        { q: /DataSource of projects:.*at views\[0\], or end/u, pick: /^RowsEach/u },
        {
          q: /with RowsEach as views\[0\]: Show the rows as a vertical stack or as a responsive grid/u,
          pick: '"grid"',
        },
        {
          q: /with RowsEach as views\[0\]: Text shown when there are no rows/u,
          pick: '"No projects"',
        },
        {
          q: /with RowsEach as views\[0\]: .*at views\[0\]\/content\[0\], or end/u,
          pick: /^FieldValue/u,
        },
        {
          q: /with RowsEach as views\[0\]: .*at views\[0\]\/content\[1\], or end/u,
          pick: /^InlineEditField/u,
        },
        {
          q: /with FieldValue as views\[0\]\/content\[0\]: The field shown/u,
          pick: /the field title/u,
        },
        {
          q: /with InlineEditField as views\[0\]\/content\[1\]: A writable/u,
          pick: /the field status/u,
        },
      ],
    });
    const outcome = await controllerFor(h, classifier).run(
      turn(
        'Projects as a grid, each showing its title with an inline status edit, "No projects" when empty.',
      ),
    );
    expect(outcome, outcome.summary).toMatchObject({ next: { kind: "done" } });
    recorded(outcome);
    // A row's record, id, rowId and refresh bind by name: none is asked.
    expect(
      round1(classifier).some(([, question]) =>
        /RowsEach's or RecordDetail's record|RecordDetail's selected id|Reloads RecordDetail/u.test(
          question.instructions,
        ),
      ),
    ).toBe(false);
    const trace = outcome.trace as Record<string, any>;
    expect(trace.interpretations).toEqual(
      expect.arrayContaining([
        "  views[0]: RowsEach",
        "  views[0]/layout: grid",
        "  views[0]/content[0]: FieldValue",
        "  views[0]/content[0]/field: title",
        "  views[0]/content[1]: InlineEditField",
        "  views[0]/content[1]/field: status",
      ]),
    );
    expect(await h.revisions()).toBe(2);
    expect(await h.headMain()).toContain("<ProjectsDataSource />");
    const own = await h.headAt(instanceModule("projects-data-source"));
    expect(own).toContain('data-layout="grid"');
    expect(own).toContain("keyed=");
    expect(own).toContain("RecordValue");
    expect(own).toContain("InlineField");
    expect(own).toContain('"No projects"');
    expect(own).not.toContain("hole(");
  }, 120_000);

  it("conditions: a FieldCondition banner per archived row, and a ValueCondition over a StateNumber with no value asked beside its operator", async () => {
    const h = await harness({
      exports: new Set([
        "DataSource",
        "RowsEach",
        "FieldCondition",
        "StateNumber",
        "ValueCondition",
      ]),
    });
    const classifier = scriptedClassifier({
      members: ["DataSource of projects", "StateNumber"],
      rules: [
        { q: /DataSource of projects:.*at views\[0\], or end/u, pick: /^RowsEach/u },
        { q: /with RowsEach as views\[0\]: Show the rows as a vertical stack/u, pick: '"stack"' },
        {
          q: /with RowsEach as views\[0\]: Text shown when there are no rows/u,
          pick: '"No projects"',
        },
        {
          q: /with RowsEach as views\[0\]: .*at views\[0\]\/content\[0\], or end/u,
          pick: /^FieldCondition/u,
        },
        {
          q: /with FieldCondition as views\[0\]\/content\[0\]: The compared field/u,
          pick: /the field status/u,
        },
        {
          q: /with FieldCondition as views\[0\]\/content\[0\] and views\[0\]\/content\[0\]\/field status: How the field compares/u,
          pick: '"equals"',
        },
        {
          q: /field status and views\[0\]\/content\[0\]\/operator equals: The literal the field is compared with/u,
          pick: '"archived"',
        },
        {
          q: /with FieldCondition as views\[0\]\/content\[0\]: Shown while the comparison is true/u,
          pick: /^Banner/u,
        },
        {
          q: /with Banner as views\[0\]\/content\[0\]\/content: The banner text/u,
          pick: '"Archived"',
        },
        { q: /StateNumber:.*at content\[0\], or end/u, pick: /^ValueCondition/u },
        {
          q: /with ValueCondition as content\[0\]: The compared accessor/u,
          pick: /the binding value/u,
        },
        {
          q: /with ValueCondition as content\[0\] and content\[0\]\/subject value: How the value compares/u,
          pick: '"greater-than"',
        },
        {
          q: /and content\[0\]\/operator greater-than: The literal the value is compared with/u,
          pick: "2",
        },
        {
          q: /with ValueCondition as content\[0\]: Shown while the comparison is true/u,
          pick: /^Banner/u,
        },
        { q: /with Banner as content\[0\]\/content: The banner text/u, pick: '"Advanced options"' },
      ],
    });
    const outcome = await controllerFor(h, classifier).run(
      turn(
        'Projects one per row with an "Archived" banner on archived ones, "No projects" when empty, and a level number that shows "Advanced options" while it is greater than 2.',
      ),
    );
    expect(outcome, outcome.summary).toMatchObject({ next: { kind: "done" } });
    recorded(outcome);
    // The subject and operator questions' shapes are classifier-element-construction.test.ts's.
    const trace = outcome.trace as Record<string, any>;
    expect(trace.interpretations).toEqual(
      expect.arrayContaining([
        "  views[0]/content[0]/field: status",
        "  views[0]/content[0]/operator: equals",
        "  views[0]/content[0]/value: archived",
        "  content[0]/subject: value",
        "  content[0]/operator: greater-than",
        "  content[0]/value: 2 (from the request)",
      ]),
    );
    expect(await h.revisions()).toBe(2);
    const main = await h.headMain();
    expect(main).toContain("<ProjectsDataSource />");
    expect(main).toContain("<StateNumber />");
    const rows = await h.headAt(instanceModule("projects-data-source"));
    const level = await h.headAt(instanceModule("state-number"));
    expect(rows).toMatch(/"equals",\s*"archived"/u);
    expect(rows).toMatch(/>\s*Archived\s*</u);
    expect(level).toMatch(/"greater-than",\s*2/u);
    expect(level).toMatch(/>\s*Advanced options\s*</u);
    expect(rows).not.toContain("hole(");
    expect(level).not.toContain("hole(");
  }, 120_000);

  const SWITCH_MESSAGE =
    'Projects one per row: "Active project" for active ones, "Archived project" for archived ones, "No projects" when empty.';
  const SWITCH_SCRIPT: Script = {
    members: ["DataSource of projects"],
    rules: [
      { q: /DataSource of projects:.*at views\[0\], or end/u, pick: /^RowsEach/u },
      { q: /with RowsEach as views\[0\]: Show the rows as a vertical stack/u, pick: '"stack"' },
      {
        q: /with RowsEach as views\[0\]: Text shown when there are no rows/u,
        pick: '"No projects"',
      },
      {
        q: /with RowsEach as views\[0\]: .*at views\[0\]\/content\[0\], or end/u,
        pick: /^FieldSwitch/u,
      },
      {
        q: /with FieldSwitch as views\[0\]\/content\[0\]: .*What does every case compare\?/u,
        pick: /^FieldCase cases comparing the field status/u,
      },
      {
        q: /with FieldCase on status as views\[0\]\/content\[0\]\/cases\[0\]: How the field compares/u,
        pick: '"equals"',
      },
      {
        q: /cases\[0\] and views\[0\]\/content\[0\]\/cases\[0\]\/operator equals: The literal/u,
        pick: '"active"',
      },
      {
        q: /with FieldCase on status as views\[0\]\/content\[0\]\/cases\[1\]: How the field compares/u,
        pick: '"equals"',
      },
      {
        q: /cases\[1\] and views\[0\]\/content\[0\]\/cases\[1\]\/operator equals: The literal/u,
        pick: '"archived"',
      },
      {
        q: /with FieldCase on status as views\[0\]\/content\[0\]\/cases\[2\]: How the field compares/u,
        pick: /^End/u,
      },
      {
        q: /with FieldCase as views\[0\]\/content\[0\]\/cases\[\d\]: Shown while this is the first case/u,
        pick: /^Banner/u,
      },
      {
        q: /with Banner as views\[0\]\/content\[0\]\/cases\[0\]\/content: The banner text/u,
        pick: '"Active project"',
      },
      {
        q: /with Banner as views\[0\]\/content\[0\]\/cases\[1\]\/content: The banner text/u,
        pick: '"Archived project"',
      },
    ],
  };
  const SWITCH_EXPORTS = new Set([
    "DataSource",
    "RowsEach",
    "FieldSwitch",
    "FieldCase",
    "ValueCase",
  ]);

  it("status switch: a tied case comparison is asked, and its answer resumes with the same per-case question ids", async () => {
    const h = await harness({ exports: SWITCH_EXPORTS });
    const tied: Script = {
      ...SWITCH_SCRIPT,
      rules: [
        {
          q: /with FieldCase on status as views\[0\]\/content\[0\]\/cases\[1\]: How the field compares/u,
          tie: [/^"equals"$/u, /^"not-equals"$/u],
        },
        ...SWITCH_SCRIPT.rules!,
      ],
    };
    const controller = controllerFor(h, scriptedClassifier(tied));
    const pending = await controller.run(turn(SWITCH_MESSAGE));
    expect(pending.next, pending.summary).toEqual({ kind: "pending" });
    recorded(pending);
    expect(await h.revisions()).toBe(1);
    const option = optionsOf(pending).find((row) => row.label === "equals")!;
    expect(optionsOf(pending).map((row) => row.label)).toEqual(
      expect.arrayContaining(["equals", "not-equals"]),
    );
    const classifier = scriptedClassifier(tied);
    const resumed = await controllerFor(h, classifier).run(
      turn(option.label, {
        pending: { turnId: "classifier_tie", request: SWITCH_MESSAGE, pending: pending.pending! },
        answer: { turnId: "classifier_tie", answer: { option: option.key } },
      }),
    );
    expect(resumed.next, resumed.summary).toEqual({ kind: "done" });
    recorded(resumed);
    // The resumed turn keeps the answers it had: the subject and the first case are not asked again.
    expect(
      sent(classifier).some((question) =>
        /What does every case compare\?|cases\[0\]: How the field compares/u.test(
          question.instructions,
        ),
      ),
    ).toBe(false);
    expect(
      sent(classifier).some((question) =>
        /cases\[1\]\/content: The banner text/u.test(question.instructions),
      ),
    ).toBe(true);
    expect(await h.headMain()).toContain("<ProjectsDataSource />");
    const rows = await h.headAt(instanceModule("projects-data-source"));
    expect(rows).toMatch(/"status"\)?,\s*"equals",\s*"archived"/u);
    expect(rows).toMatch(/>\s*Archived project\s*</u);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// Blueprints

describe("blueprints", () => {
  const EXPORTS = new Set([
    ...CLASSIFIER_TEST_TEMPLATE_EXPORTS,
    "Selection",
    "OpenRecordAction",
    "EditRecordAction",
    "RecordDetail",
  ]);
  /** The host's mutations, in order, around the real host. */
  /** The assembly `id` as the host reads it (the assembly tools are the tool stage's). */
  async function assemblyOf(h: Harness, id: string) {
    const read = await h.host.assemblies!(target, {
      attachmentKey: SESSION,
      query: { kind: "assembly-read", id },
    });
    if (read.result.kind !== "assembly") throw new Error(JSON.stringify(read.result));
    return read.result.assembly;
  }
  function recording(h: Harness) {
    const mutations: Parameters<SourceTargetToolHostV1["mutate"]>[1][] = [];
    const results: SourceTargetResultV1[] = [];
    const host: SourceTargetToolHostV1 = {
      ...h.host,
      mutate: async (at, request) => {
        mutations.push(request);
        const result = await h.host.mutate(at, request);
        results.push(result);
        return result;
      },
    };
    return { host, mutations, results };
  }

  it("a list of tasks with a detail panel selects MasterDetail over a RecordList it builds, asks its parameters and saves once", async () => {
    const h = await harness({ exports: EXPORTS });
    const before = await h.revisions();
    const { host, mutations } = recording(h);
    const classifier = scriptedClassifier({
      members: ["MasterDetail of tasks", "RecordList of tasks"],
      rules: [
        {
          q: /MasterDetail of tasks: The field shown as each record's title/u,
          pick: /^the field label/u,
        },
        {
          q: /MasterDetail of tasks: The field shown as each record's detail/u,
          pick: /^the field done/u,
        },
        { q: /MasterDetail of tasks: Include the Remove row action/u, pick: "No" },
      ],
    });
    const outcome = await controllerFor({ ...h, host }, classifier).run(
      turn("a list of tasks with a detail panel"),
    );
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    const trace = recorded(outcome).trace as Record<string, any>;
    // The blueprint's question is its description; the RecordList it builds is dropped.
    expect(
      sent(classifier).find((question) =>
        /building block: MasterDetail of tasks/u.test(question.instructions),
      )!.instructions,
    ).toContain(
      "(A record list with create, open, edit and remove actions beside the selected record's detail.)",
    );
    expect(trace.selected).toEqual([idOf(trace, "MasterDetail of tasks")]);
    // A toggle is yes or no (or its default); a field parameter is a Choice over the collection's fields.
    const asked = (pattern: RegExp) =>
      Object.values(
        sent(classifier).find((question) => pattern.test(question.instructions))!.criteria!,
      );
    expect(asked(/MasterDetail of tasks: Include the Remove row action/u)).toEqual([
      "Not asked for: keep the default (true)",
      "No",
    ]);
    expect(asked(/MasterDetail of tasks: The field shown as each record's title/u)).toEqual([
      "the field done (boolean | null)",
      "the field id (string)",
      "the field label (string | null)",
    ]);
    expect(asked(/MasterDetail of tasks: Show the records as a table or as cards/u)).toEqual([
      'Not asked for: keep the default ("table")',
      '"cards"',
    ]);
    // One create: the blueprint with its parameters, its component part where the placement step put it.
    expect(mutations).toEqual([
      expect.objectContaining({
        operation: "catalog-instance-create-set",
        templateFills: [
          {
            blueprint: "MasterDetail",
            params: {
              collection: "tasks",
              titleField: "label",
              detailField: "done",
              withRemove: false,
            },
            placements: {
              main: {
                kind: "jsx",
                parent: { kind: "component", path: MAIN, name: "Main" },
                placement: { kind: "last" },
              },
            },
          },
        ],
      }),
    ]);
    expect(await h.revisions()).toBe(before + 1);
    // The review does not offer the dropped RecordList of tasks again; one over another collection stays.
    const next = Object.values(
      sent(classifier).find((question) =>
        question.instructions.startsWith("What should be built or changed next"),
      )!.criteria!,
    );
    expect(next.some((criterion) => criterion!.startsWith("RecordList of tasks"))).toBe(false);
    expect(next.some((criterion) => criterion!.startsWith("RecordList of projects"))).toBe(true);
    const [main] = (await h.call("template_instance_list", {})).instances;
    expect(main).toMatchObject({
      item: "library:Selection",
      assembly: { id: expect.stringMatching(/^a:/u), part: "main" },
    });
    expect(await assemblyOf(h, main.assembly.id)).toMatchObject({
      blueprint: { name: "MasterDetail" },
      parts: { main: { state: "present", instance: main.id } },
      params: {
        collection: "tasks",
        titleField: "label",
        detailField: "done",
        presentation: "table",
        withRemove: false,
      },
    });
  }, 120_000);

  /**
   * A MasterDetail of tasks whose part `main` had its `list` child edited by hand through the tools:
   * `edit` rewrites its recorded fills, so the changed slot is recorded as an override.
   */
  async function grouped(edit: (list: Record<string, any>) => Record<string, any>, wrap?: Wrap) {
    const h = await harness({ exports: EXPORTS, ...(wrap === undefined ? {} : { wrap }) });
    const created = await h.call("application_write", {
      operations: [
        {
          kind: "assembly.create",
          blueprint: "MasterDetail",
          params: { collection: "tasks", titleField: "label", detailField: "done" },
          placements: {
            main: { kind: "new-module", path: `karst-programs/${PROGRAM}/Tasks.tsx` },
          },
        },
      ],
    });
    expect(created, JSON.stringify(created)).toMatchObject({ status: "saved" });
    const id = created.entries[0].parts[0].instance as string;
    const assembly = created.entries[0].assembly.id as string;
    const list = (await h.call("template_instance_read", { id })).instance.record.fills
      .list as Record<string, any>;
    const child = (node: Record<string, any>): Record<string, unknown> => ({
      key: node.key,
      template: { library: (node.item as string).slice("library:".length) },
      fills: Object.fromEntries(
        Object.entries(node.fills as Record<string, any>).map(([slot, fill]) => [
          slot,
          fill.kind === "child-template"
            ? { kind: fill.kind, ...child(fill) }
            : fill.kind === "child-list"
              ? { kind: fill.kind, items: fill.items.map(child) }
              : fill,
        ]),
      ),
    });
    expect(
      await h.call("application_write", {
        operations: [
          {
            kind: "instance.update",
            id,
            changes: { fills: { list: { kind: "child-template", ...child(edit(list)) } } },
          },
        ],
      }),
    ).toMatchObject({ status: "saved" });
    return {
      ...h,
      id,
      assembly,
      list,
      read: async () => (await h.call("template_instance_read", { id })).instance.record,
      params: async () => (await assemblyOf(h, assembly)).params,
    };
  }
  /** The edit round's target: the assembly's part `id`. */
  const part = (id: string): Rule => ({
    q: /^Which existing collection, template instance or element/u,
    pick: id,
  });
  /** The title field edited by hand to `done`. */
  const titleEdited = (list: Record<string, any>) => ({
    ...list,
    fills: { ...list.fills, titleField: { kind: "field-path", path: ["done"] } },
  });

  it("editing a part offers its assembly's parameters, asks a conflict as keep or take and saves one assembly update", async () => {
    const h = await grouped(titleEdited);
    const { id, list } = h;
    const before = await h.revisions();
    const { host, mutations, results } = recording(h);
    const classifier = scriptedClassifier({
      kind: "edit",
      rules: [
        part(h.id),
        {
          q: /Which slot of the template instance /u,
          pick: /^parameter titleField of MasterDetail/u,
        },
        { q: /MasterDetail: The field shown as each record's title/u, pick: /^the field done/u },
        { q: /conflicts with an earlier edit/u, pick: "take" },
      ],
    });
    const outcome = await controllerFor({ ...h, host }, classifier).run(
      turn("show whether each task is done as its title"),
    );
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    recorded(outcome);
    // The slot Choice lists the assembly's parameters beside the slots; the collection is not offered.
    const slots = Object.values(
      sent(classifier).find((question) =>
        /Which slot of the template instance /u.test(question.instructions),
      )!.criteria!,
    );
    expect(slots).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^parameter titleField of MasterDetail: /u),
        expect.stringMatching(/^parameter withRemove of MasterDetail: /u),
        expect.stringMatching(/^parameter presentation of MasterDetail: /u),
      ]),
    );
    expect(slots.some((label) => label!.startsWith("parameter collection "))).toBe(false);
    expect(
      Object.values(
        sent(classifier).find((question) =>
          /conflicts with an earlier edit/u.test(question.instructions),
        )!.criteria!,
      ),
    ).toEqual([
      `Keep the earlier edit at ${list.key}/titleField`,
      `Take the value the change of parameter titleField gives at ${list.key}/titleField`,
    ]);
    // The conflict refuses and saves nothing; the same assembly update with the resolution saves once.
    expect(
      mutations.map((row) => [row.operation, row.assemblyId, row.instanceId, row.catalogChanges]),
    ).toEqual([
      ["catalog-assembly-update", h.assembly, undefined, { params: { titleField: "done" } }],
      [
        "catalog-assembly-update",
        h.assembly,
        undefined,
        {
          params: { titleField: "done" },
          resolutions: { [`main:${list.key}/titleField`]: "take" },
        },
      ],
    ]);
    expect(results[1]).toMatchObject({ assembly: { id: h.assembly } });
    expect(outcome.summary).toBe(`Updated assembly ${h.assembly}: parameter titleField`);
    expect(results.map((row) => row.status)).toEqual(["refused", "saved"]);
    expect(results[0]!.diagnostics.map((row) => row.code)).toEqual([
      "KST_ASSEMBLY_OVERRIDE_CONFLICT",
    ]);
    expect(await h.revisions()).toBe(before + 1);
    const after = (await h.call("template_instance_read", { id })).instance.record;
    expect((await h.params()).titleField).toBe("done");
    expect(after.overrides ?? {}).toEqual({});
    expect(after.fills.list.fills.titleField).toEqual({ kind: "field-path", path: ["done"] });
  }, 120_000);

  it("a conflict whose address the change removes is taken without a question and reported", async () => {
    // A hand edit of the Remove action's text; turning withRemove off removes that action.
    const h = await grouped((list) => ({
      ...list,
      fills: {
        ...list.fills,
        rowActions: {
          ...list.fills.rowActions,
          items: list.fills.rowActions.items.map((item: Record<string, any>) =>
            item.item === "library:RemoveRecordAction"
              ? {
                  ...item,
                  fills: { ...item.fills, label: { kind: "literal", value: "Remove" } },
                }
              : item,
          ),
        },
      },
    }));
    const remove = (h.list.fills.rowActions.items as Record<string, any>[]).find(
      (item) => item.item === "library:RemoveRecordAction",
    )!.key as string;
    const key = `main:${remove}/label`;
    const before = await h.revisions();
    const { host, mutations } = recording(h);
    const classifier = scriptedClassifier({
      kind: "edit",
      rules: [
        part(h.id),
        {
          q: /Which slot of the template instance /u,
          pick: /^parameter withRemove of MasterDetail/u,
        },
        { q: /MasterDetail: Include the Remove row action/u, pick: "No" },
      ],
    });
    const outcome = await controllerFor({ ...h, host }, classifier).run(
      turn("remove the remove button"),
    );
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    const trace = recorded(outcome).trace as Record<string, any>;
    expect(trace.interpretations).toContain(`${key}: take (removed)`);
    expect(
      sent(classifier).some((question) =>
        /conflicts with an earlier edit/u.test(question.instructions),
      ),
    ).toBe(false);
    expect(mutations.map((row) => row.catalogChanges?.resolutions)).toEqual([
      undefined,
      { [key]: "take" },
    ]);
    expect(await h.revisions()).toBe(before + 1);
    const after = await h.read();
    expect((await h.params()).withRemove).toBe(false);
    expect(after.overrides ?? {}).toEqual({});
  }, 120_000);

  it("a template instance, an assembly and an element change as one set: the assembly's conflict is asked under its target, and the same set saves once with the resolution", async () => {
    const h = await grouped(titleEdited);
    // A template instance of no assembly beside the assembly's part, and the program's heading.
    expect(
      await h.call("application_write", {
        operations: [
          {
            kind: "instance.create",
            template: { library: "RecordList" },
            placement: { kind: "new-module", path: `karst-programs/${PROGRAM}/List.tsx` },
            fills: {
              collection: { kind: "literal", value: "projects" },
              titleField: { kind: "field-path", path: ["title"] },
              detailField: { kind: "field-path", path: ["status"] },
              sortDescending: { kind: "literal", value: false },
              presentation: { kind: "literal", value: "table" },
              rowActions: {
                kind: "child-list",
                items: [
                  {
                    key: "c:status",
                    template: { library: "SetFieldAction" },
                    fills: {
                      rowId: { kind: "scope-binding", name: "rowId" },
                      field: { kind: "field-path", path: ["status"] },
                      value: { kind: "literal", value: "active" },
                    },
                  },
                ],
              },
            },
          },
        ],
      }),
    ).toMatchObject({ status: "saved" });
    const listed = (await h.call("template_instance_list", {})).instances as readonly {
      readonly id: string;
      readonly item: string;
    }[];
    const list = listed.find((row) => row.item === "library:RecordList")!.id;
    const before = await h.revisions();
    const { host, mutations, results } = recording(h);
    const thing = (item: string) =>
      `[\\s\\S]*The thing: the template instance \\w+ \\(library:${item}\\) in `;
    const yes = (item: string): Rule => ({
      q: new RegExp(
        `^Does the latest request ask to change this existing thing\\?${thing(item)}`,
        "u",
      ),
      pick: true,
    });
    const classifier = scriptedClassifier({
      kind: "edit",
      rules: [
        { q: /^Does the latest request ask to change more than one existing thing/u, pick: true },
        { q: /^How many existing things/u, pick: "three" },
        yes("RecordList"),
        yes("Selection"),
        {
          q: /^Does the latest request ask to change this existing thing\?[\s\S]*The thing: the element "Projects" <h1> /u,
          pick: true,
        },
        {
          q: new RegExp(`Which slot of the template instance${thing("RecordList")}`, "u"),
          pick: /rowActions\[0\]\/value/u,
        },
        {
          q: new RegExp(`Which slot of the template instance${thing("Selection")}`, "u"),
          pick: /^parameter titleField of MasterDetail/u,
        },
        { q: /MasterDetail: The field shown as each record's title/u, pick: /^the field id/u },
        { q: /conflicts with an earlier edit/u, pick: "take" },
        { q: /Change the text an existing element shows/u, pick: true },
        { q: /which phrase of the request is the new text/u, pick: '"Tasks"' },
        { q: /The value the field is set to/u, pick: /archived/u },
      ],
    });
    const outcome = await controllerFor({ ...h, host }, classifier).run(
      turn(
        'make the row action archive projects, show each task\'s id as its title and make the heading say "Tasks"',
      ),
    );
    expect(outcome.next, outcome.summary).toEqual({ kind: "done" });
    recorded(outcome);
    // One set of three kinds, the catalog updates before the element edit; the conflict refuses it and names the assembly's entry.
    expect(mutations.map((row) => row.operation)).toEqual([
      "application-write",
      "application-write",
    ]);
    const kinds = mutations[0]!.applicationWrite!.operations.map((entry) => entry.kind);
    expect([...kinds].sort()).toEqual(["assembly.update", "instance.update", "nf-edit"]);
    expect(kinds[2]).toBe("nf-edit");
    const at = kinds.indexOf("assembly.update");
    expect(results.map((row) => row.status)).toEqual(["refused", "saved"]);
    expect(results[0]).toMatchObject({
      diagnostics: [{ code: "KST_ASSEMBLY_OVERRIDE_CONFLICT" }],
      application: { entries: [{ index: at, outcome: "refused" }] },
    });
    // The same ordered set again, with the resolution on the assembly's entry alone.
    const key = `main:${h.list.key}/titleField`;
    expect(
      mutations[1]!.applicationWrite!.operations.map((entry, index) =>
        index === at ? { ...entry, changes: { params: { titleField: "id" } } } : entry,
      ),
    ).toEqual(mutations[0]!.applicationWrite!.operations);
    expect(mutations[1]!.applicationWrite!.operations[at]).toMatchObject({
      kind: "assembly.update",
      id: h.assembly,
      changes: { params: { titleField: "id" }, resolutions: { [key]: "take" } },
    });
    // The conflict's question carries the part's candidate key and its address, and names the part.
    const conflict = classifier.requests
      .flatMap((request) => Object.entries(request.questions))
      .find(([, question]) => /conflicts with an earlier edit/u.test(question.instructions))!;
    expect(conflict[0]).toBe(`${h.id}-edit-conflict-${key}`);
    expect(conflict[1].instructions).toMatch(
      /The thing: the template instance \w+ \(library:Selection\) in /u,
    );
    expect(results[1]!.application!.entries.map((entry) => entry.outcome)).toEqual([
      "changed",
      "changed",
      "changed",
    ]);
    expect(await h.revisions()).toBe(before + 1);
    // Read back: each change landed on its own thing.
    expect((await h.params()).titleField).toBe("id");
    expect((await h.read()).overrides ?? {}).toEqual({});
    expect(
      (await h.call("template_instance_read", { id: list })).instance.record.fills.rowActions
        .items[0].fills.value.value,
    ).toBe("archived");
    expect(await h.headMain()).toMatch(/<h1>\s*Tasks\s*<\/h1>/u);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// Adding fields to an existing collection: scripted classifier,
// the real controller, and a project host whose saves run through the project's own filler. Every
// case reads the saved source, or the catalog read from it, back.

describe("adding fields to a collection on a project target", () => {
  type Stack = ReturnType<typeof projectStack>;
  type Recorded = Readonly<Record<string, any>>;
  const literal = (value: unknown) => ({ kind: "literal", value });
  const scope = (name: string) => ({ kind: "scope-binding", name });
  const field = (...path: string[]) => ({ kind: "field-path", path });
  const child = (library: string, fills: Record<string, unknown>) => ({
    template: { library },
    fills,
  });
  const table = { sortDescending: literal(false), presentation: literal("table") };
  /** A list page of `collection` outside every assembly, with a create and an edit form; `list` sets more of its list. */
  const listPage = (path: string, collection: string, list: Record<string, unknown> = {}) => ({
    template: { library: "CollectionPage" },
    fills: {
      collection: literal(collection),
      list: {
        kind: "child-template",
        ...child("RecordList", {
          ...table,
          ...list,
          toolbarActions: { kind: "child-list", items: [child("CreateRecordAction", {})] },
          rowActions: {
            kind: "child-list",
            items: [child("EditRecordAction", { rowId: scope("rowId") })],
          },
        }),
      },
    },
    placement: { kind: "route", path, export: "named" },
  });
  /** A stored list of `collection` with one column, as a cell of the board. */
  const boardList = (collection: string) =>
    child("ColElement", {
      children: {
        kind: "child-template",
        ...child("RecordList", {
          ...table,
          collection: literal(collection),
          columns: literal([{ key: "name", header: "Name" }]),
        }),
      },
    });
  /** The catalog read from the stack's saved source: collections, their places, template-instance records and the assembly. */
  async function read(p: Stack) {
    const catalog = await p.session();
    const collections = catalog.collections(),
      listed = catalog.instances({ kind: "list" }),
      grouped = catalog.instances({ kind: "assembly-list" });
    if (
      collections.kind !== "collections" ||
      listed.kind !== "listed" ||
      grouped.kind !== "assemblies"
    )
      throw new Error(JSON.stringify([collections.kind, listed.kind, grouped.kind]));
    const collection = (name: string): CollectionV1 =>
      collections.collections.find((row) => row.name === name)!;
    const at = (name: string, module: string, address: string) => {
      const place = collection(name).places.find(
        (row): row is Exclude<CollectionPlaceV1, { readonly class: "hand-written" }> =>
          row.class !== "hand-written" && row.module === module && row.address === address,
      );
      if (place === undefined) throw new Error(`${name} has no place ${module} ${address}`);
      return place;
    };
    return {
      at,
      /** A collection's fields in declared order, and one field's descriptor. */
      fields: (name: string) => {
        const { fields } = collection(name);
        if (fields === "unreadable") throw new Error(`${name} is unreadable`);
        return fields.map((row) => row.name);
      },
      descriptor: (name: string, of: string) => {
        const { fields } = collection(name);
        return fields === "unreadable"
          ? undefined
          : fields.find((row) => row.name === of)?.descriptor;
      },
      /** A place's class and what it shows: a form's input names, a stored list's column keys, or a default list's columns. */
      place: (name: string, module: string, address: string) => {
        const place = at(name, module, address);
        return {
          class: place.class,
          shows:
            place.entries === undefined
              ? place.shown
              : (place.entries as readonly Recorded[]).map((entry) => entry.name ?? entry.key),
        };
      },
      /** A template instance's record by its module. */
      record: (path: string) => {
        const row = listed.instances.find((instance) => instance.path === path)!;
        const found = catalog.instances({ kind: "read", id: row.id });
        if (found.kind !== "read") throw new Error(JSON.stringify(found));
        return {
          id: row.id,
          ...(found.instance.record as unknown as {
            readonly fills: Recorded;
            readonly overrides?: Recorded;
          }),
        };
      },
      assembly: grouped.assemblies[0]! as unknown as {
        readonly id: string;
        readonly params: { readonly fields: readonly Recorded[] };
      },
    };
  }
  type Read = Awaited<ReturnType<typeof read>>;
  /** Recorded fills with the literal at one slot address (`list/rowActions[0]/fields`) replaced, and every other member as it is. */
  const withPlace = (fills: Recorded, address: string, value: readonly unknown[]): Recorded => {
    const [head, ...rest] = address.split("/");
    if (rest.length === 0) return { ...fills, [head!]: literal(value) };
    const item = /^(.+)\[(\d+)\]$/u.exec(head!);
    const slot = item?.[1] ?? head!;
    const into = (row: Recorded): Recorded => ({
      ...row,
      fills: withPlace(row.fills, rest.join("/"), value),
    });
    return {
      ...fills,
      [slot]:
        item === null
          ? into(fills[slot])
          : {
              ...fills[slot],
              items: fills[slot].items.map((row: Recorded, index: number) =>
                index === Number(item[2]) ? into(row) : row,
              ),
            },
    };
  };
  /**
   * The controller writes a place by sending its instance's whole root slot again, from a copy of the
   * recorded fills. So the instance at `path` must record, after the save, what it recorded before
   * with each place of `places` extended by its new entries, and nothing else changed: sibling slots,
   * child keys and versions. A place that stored no list before starts from `shown`.
   */
  const expectOnlyPlaces = (
    before: Read,
    after: Read,
    collection: string,
    path: string,
    places: Readonly<Record<string, readonly unknown[]>>,
    shown: readonly unknown[] = [],
  ): void => {
    const expected = Object.entries(places).reduce(
      (fills, [address, added]) =>
        withPlace(fills, address, [
          ...((before.at(collection, path, address).entries as readonly unknown[] | undefined) ??
            shown),
          ...added,
        ]),
      before.record(path).fills,
    );
    expect(after.record(path).fills, path).toEqual(expected);
  };
  /** A new field as a form asks it, and as a list shows it. */
  const input = (name: string, kind: string) => ({
    name,
    label: name[0]!.toUpperCase() + name.slice(1),
    input: kind,
    required: false,
  });
  const column = (key: string) => ({ key, header: key[0]!.toUpperCase() + key.slice(1) });
  const PHONE_AND_BIRTHDAY_INPUTS = [input("phone", "text"), input("birthday", "date")];

  const BASE: readonly ProjectFile[] = [
    {
      path: "src/app.tsx",
      source:
        'import { createRouter } from "@solidjs/router";\n' +
        "function Home() {\n  return <main><h1>Home</h1></main>;\n}\n" +
        'const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n' +
        "export default function App() {\n  return <Router>{(props) => props.children}</Router>;\n}\n",
    },
    {
      path: "src/notes.ts",
      source:
        'import { collection } from "karst/db";\nexport const Notes = collection("notes", {\n  body: { type: "text", required: true },\n  pinned: { type: "boolean" },\n}, { title: "body" });\n' +
        'export const Tags = collection("tags", {\n  label: { type: "text", required: true },\n});\n',
    },
  ];
  const MAIN = "src/recipes-collection-page.tsx",
    RECORD = "src/recipes-record-page.tsx",
    TABLE = "src/RecipeTable.tsx",
    BOARD = "src/Board.tsx",
    CONTACTS = "src/Contacts.tsx",
    NOTES = "src/NotesPage.tsx";
  /**
   * Three owners: `recipes` is owned by a CRUD assembly (its `fields` parameter), `contacts`
   * by a `Collection` template instance, and `notes` and `tags` are declared by hand in one module.
   * Outside the assembly: a list page of `contacts` on its default columns, list pages of `notes`
   * and `recipes` with stored columns, and a board whose one instance lists `contacts` and `recipes`.
   */
  let fixture: readonly ProjectFile[];
  beforeAll(async () => {
    const p = projectStack({ files: BASE });
    await p.create([
      {
        blueprint: "CRUD",
        params: {
          collection: "recipes",
          titleField: "name",
          fields: [
            { name: "name", type: "text", required: true },
            { name: "notes", type: "text", multiline: true },
            { name: "servedOn", type: "date" },
          ],
        },
      },
    ]);
    await p.create([
      {
        template: { library: "Collection" },
        fills: {
          name: literal("contacts"),
          fields: literal({ name: { type: "text", required: true }, email: { type: "text" } }),
          title: literal("name"),
        },
        placement: { kind: "module", path: "src/contacts.ts", export: "named" },
      },
    ]);
    await p.create([
      listPage(CONTACTS, "contacts", { titleField: field("name"), detailField: field("email") }),
    ]);
    await p.create([
      listPage(NOTES, "notes", { columns: literal([{ key: "body", header: "Body" }]) }),
    ]);
    await p.create([
      listPage(TABLE, "recipes", { columns: literal([{ key: "name", header: "Name" }]) }),
    ]);
    await p.create([
      {
        template: { library: "GridElement" },
        fills: {
          children: { kind: "child-list", items: [boardList("contacts"), boardList("recipes")] },
        },
        placement: { kind: "route", path: BOARD, routePath: "/board", export: "named" },
      },
    ]);
    fixture = p.files();
  }, 240_000);

  // Scripted classifier. A rule names its collection, so two collections of one request are read apart.
  const picks = (collection: string): Rule => ({
    q: /^Which existing collection, template instance or element/u,
    pick: new RegExp(`^Add fields to the collection ${collection},`, "u"),
  });
  /** The classifier finds `fields` (phrase to kind) as the new fields of `collection`, and no default. */
  const finds = (collection: string, fields: Readonly<Record<string, string>>): readonly Rule[] => [
    ...Object.entries(fields).flatMap(([phrase, kind]): Rule[] => [
      {
        q: new RegExp(
          `existing collection ${collection}: does it ask for a field called "${phrase}"`,
          "u",
        ),
        pick: true,
      },
      {
        q: new RegExp(
          `existing collection ${collection} with a field "${phrase}" \\(${phrase}\\): which kind`,
          "u",
        ),
        pick: kind,
      },
    ]),
    { q: /which phrase of the request is that field's default value/u, pick: "missing" },
  ];
  const SEVERAL: Rule = {
    q: /^Does the latest request ask to change more than one existing thing/u,
    pick: true,
  };
  const count = (pick: string): Rule => ({ q: /^How many existing things/u, pick });
  const adds = (collection: string): Rule => ({
    q: new RegExp(
      `^Does the latest request ask to add fields to the collection ${collection},`,
      "u",
    ),
    pick: true,
  });
  const example = (collection: string) =>
    `add phone and a birthday date to ${collection}, and show them on the edit form`;
  /** The classifier's reading of the example: the collection, its two fields, and every edit form offered as a place the request names. */
  const exampleScript = (collection: string): Script => ({
    kind: "edit",
    rules: [
      picks(collection),
      ...finds(collection, { phone: "text", birthday: "date" }),
      {
        q: /does it say that the new fields should be shown in this place: [^\n]*: the fields its edit form asks/u,
        pick: true,
      },
    ],
  });
  const ROWS = [
    { name: "phone", kind: "text" },
    { name: "birthday", kind: "date" },
  ];

  /** The request as the classifier reads it: the prefill and the one review end at the first collection's rows form, with nothing submitted. */
  const requested = async (p: Stack, script: Script, message: string) => {
    const rows = await p.ask(scriptedClassifier(script), projectTurn(message));
    expect(rows.next, rows.summary).toEqual({ kind: "pending" });
    recorded(rows);
    expect(purposes(rows).at(-1)).toBe("classifier-edit-review");
    expect(stateOf(rows)).toMatchObject({ kind: "collection-fields", step: "rows" });
    expect(p.operations).toEqual([]);
    return rows;
  };
  /** The user's answer to an open question: a form's value, or the key of a pick or a confirmation. What the user answers is not reviewed again: the classifier is asked nothing. */
  const answered = async (p: Stack, asked: ClassifierTurnOutcome, value: unknown) => {
    const classifier = scriptedClassifier({ kind: "answer" });
    const outcome = await p.ask(
      classifier,
      typeof value === "string" ? projectReply(asked, "Answered", value) : submitted(asked, value),
    );
    recorded(outcome);
    expect(classifier.requests, outcome.summary).toHaveLength(0);
    return outcome;
  };
  /** An open places step: its switches by label, and the ones that start on. */
  const switches = (asked: ClassifierTurnOutcome) => {
    const form = asked.pending!.form;
    if (form.kind !== "input" || form.step !== "places")
      throw new Error(`not a places step: ${asked.summary}`);
    const on = (form.values as { readonly places: readonly string[] }).places;
    return {
      labels: form.optionLabels.map((row) => row.label),
      on: form.optionLabels.filter((row) => on.includes(row.option)).map((row) => row.label),
    };
  };
  /** The places step's answer with exactly `labels` switched on. */
  const switched = (asked: ClassifierTurnOutcome, ...labels: readonly string[]) => {
    const form = asked.pending!.form as Extract<ClassifierFormV1, { kind: "input" }>;
    return {
      places: labels.map((label) => {
        const row = form.optionLabels.find((option) => option.label === label);
        if (row === undefined)
          throw new Error(`no place ${label} in ${JSON.stringify(form.optionLabels)}`);
        return row.option;
      }),
    };
  };
  /** A submitted set's entries: each entry's kind and the object it changes. */
  const entriesOf = (p: Stack, index = -1) =>
    (p.requests.at(index)!.applicationWrite?.operations ?? []).map((entry) =>
      entry.kind === "nf-edit"
        ? entry.kind
        : `${entry.kind} ${(entry as { readonly id: string }).id}`,
    );
  /** The changes of one update entry of a submitted set. */
  const changesOf = (p: Stack, entry: number, request = 0): Recorded =>
    (p.requests[request]!.applicationWrite!.operations[entry] as { readonly changes?: Recorded })
      .changes!;
  const saves = (p: Stack) => p.revision() - PROJECT_SNAPSHOT.revision;

  // Each case starts its own stack over the fixture: every case saves, and reads its own saved source back.

  it("the example on a collection declared in source: prefill, review, rows form, places step, and one save of the declaration and the chosen form", async () => {
    const p = projectStack({ files: fixture });
    const before = await read(p);
    const rows = await requested(p, exampleScript("notes"), example("notes"));
    expect(rows.pending).toMatchObject({
      question: "Which fields should be added to collection notes? It already has: body, pinned",
      form: { kind: "input", step: "rows", values: { fields: ROWS } },
    });
    const places = await answered(p, rows, valuesOf(rows));
    const page = [
      "the list of NotesCollectionPage",
      "the edit form of NotesCollectionPage",
      "the create form of NotesCollectionPage",
    ];
    expect(switches(places)).toEqual({ labels: page, on: page });
    // The request names the edit form: the user switches the list and the create form off.
    const saved = await answered(p, places, switched(places, page[1]!));
    expect([saved.next, saved.summary]).toEqual([
      { kind: "done" },
      "Changed notes: added the fields phone, birthday (the edit form of NotesCollectionPage: changed)",
    ]);
    expect(p.operations).toEqual(["application-write"]);
    expect(entriesOf(p)).toEqual(["nf-edit", `instance.update ${before.record(NOTES).id}`]);
    expect(saves(p)).toBe(1);
    // The declaration gained the fields after its own, and the other collection of the module is untouched.
    expect(p.source("src/notes.ts")).toBe(
      BASE[1]!.source.replace(
        '  pinned: { type: "boolean" },\n',
        '  pinned: { type: "boolean" },\n  phone: { type: "text" },\n  birthday: { type: "date" },\n',
      ),
    );
    const after = await read(p);
    expect(after.fields("notes")).toEqual(["body", "pinned", "phone", "birthday"]);
    expect(after.place("notes", NOTES, "list/rowActions[0]/fields")).toEqual({
      class: "stored",
      shows: ["body", "pinned", "phone", "birthday"],
    });
    expectOnlyPlaces(before, after, "notes", NOTES, {
      "list/rowActions[0]/fields": PHONE_AND_BIRTHDAY_INPUTS,
    });
    // The places switched off keep what they had.
    expect(after.place("notes", NOTES, "list/toolbarActions[0]/fields")).toEqual(
      before.place("notes", NOTES, "list/toolbarActions[0]/fields"),
    );
    expect(after.place("notes", NOTES, "list/columns")).toEqual({
      class: "stored",
      shows: ["body"],
    });
  }, 240_000);

  it("the example on a Collection instance's collection: its fields slot after the declared fields and the page's forms in one save; a default list not named stays off", async () => {
    const p = projectStack({ files: fixture });
    const before = await read(p);
    const rows = await requested(p, exampleScript("contacts"), example("contacts"));
    expect(valuesOf(rows)).toEqual({ fields: ROWS });
    const places = await answered(p, rows, valuesOf(rows));
    // A stored list and the stored forms start on; the list on its default columns starts off.
    expect(switches(places)).toEqual({
      labels: [
        "the list of GridElement",
        "the list of ContactsCollectionPage",
        "the edit form of ContactsCollectionPage",
        "the create form of ContactsCollectionPage",
      ],
      on: [
        "the list of GridElement",
        "the edit form of ContactsCollectionPage",
        "the create form of ContactsCollectionPage",
      ],
    });
    const saved = await answered(
      p,
      places,
      switched(
        places,
        "the edit form of ContactsCollectionPage",
        "the create form of ContactsCollectionPage",
      ),
    );
    expect([saved.next, saved.summary]).toEqual([
      { kind: "done" },
      "Changed contacts: added the fields phone, birthday (the edit form of ContactsCollectionPage: changed, the create form of ContactsCollectionPage: changed)",
    ]);
    // The collection's own instance first, then the page: both of its forms are one fill of its `list` slot.
    expect(p.operations).toEqual(["application-write"]);
    expect(entriesOf(p)).toEqual([
      `instance.update ${before.record("src/contacts.ts").id}`,
      `instance.update ${before.record(CONTACTS).id}`,
    ]);
    expect(Object.keys(changesOf(p, 1).fills)).toEqual(["list"]);
    expect(saves(p)).toBe(1);
    // The declared fields keep their order. The new ones follow in alphabetical order, not the rows' order: the
    // project adapter owns the request from its canonical JSON, and the slot is an object, which carries no order.
    expect(p.source("src/contacts.ts")).toContain(
      'export const Contacts = collection("contacts", { name: { required: true, type: "text" }, email: { type: "text" }, birthday: { type: "date" }, phone: { type: "text" } }, { title: "name" });',
    );
    const after = await read(p);
    expect(after.fields("contacts")).toEqual(["name", "email", "birthday", "phone"]);
    expect(after.place("contacts", CONTACTS, "list/rowActions[0]/fields")).toEqual({
      class: "stored",
      shows: ["name", "email", "phone", "birthday"],
    });
    expect(after.place("contacts", CONTACTS, "list/toolbarActions[0]/fields")).toEqual({
      class: "stored",
      shows: ["name", "email", "phone", "birthday"],
    });
    expectOnlyPlaces(before, after, "contacts", CONTACTS, {
      "list/rowActions[0]/fields": PHONE_AND_BIRTHDAY_INPUTS,
      "list/toolbarActions[0]/fields": PHONE_AND_BIRTHDAY_INPUTS,
    });
    // Switched off: the default list stores no columns, and the board's list keeps its one.
    expect(after.place("contacts", CONTACTS, "list/columns")).toEqual({
      class: "default-list",
      shows: ["name", "email"],
    });
    expect(after.place("contacts", BOARD, "children[0]/children/columns")).toEqual({
      class: "stored",
      shows: ["name"],
    });
    expect(p.source(BOARD)).toBe(fixture.find((file) => file.path === BOARD)!.source);
  }, 240_000);

  it("the example on an assembly's collection: its fields parameter and a form outside the assembly in one save; the parts follow with no override", async () => {
    const p = projectStack({ files: fixture });
    const before = await read(p);
    const rows = await requested(p, exampleScript("recipes"), example("recipes"));
    expect(rows.pending).toMatchObject({
      question:
        "Which fields should be added to collection recipes? It already has: name, notes, servedOn",
      form: { values: { fields: ROWS } },
    });
    const places = await answered(p, rows, valuesOf(rows));
    // The assembly's own pages follow its parameter; the places outside it are the user's to choose.
    const outside = [
      "the list of GridElement",
      "the list of RecipesCollectionPage2",
      "the edit form of RecipesCollectionPage2",
      "the create form of RecipesCollectionPage2",
    ];
    expect(switches(places)).toEqual({ labels: outside, on: outside });
    expect(places.pending!.question).toContain(
      "These places follow the collection and gain them with nothing more to save: the edit form of RecipesRecordPage; " +
        "the list of RecipesRecordPage; the create form of RecipesCollectionPage; the list of RecipesCollectionPage; the edit form of RecipesCollectionPage.",
    );
    const saved = await answered(
      p,
      places,
      switched(places, "the edit form of RecipesCollectionPage2"),
    );
    expect([saved.next, saved.summary]).toEqual([
      { kind: "done" },
      "Changed recipes: added the fields phone, birthday (the edit form of RecipesCollectionPage2: changed)",
    ]);
    expect(p.operations).toEqual(["application-write"]);
    expect(entriesOf(p)).toEqual([
      `assembly.update ${before.assembly.id}`,
      `instance.update ${before.record(TABLE).id}`,
    ]);
    expect(changesOf(p, 0)).toEqual({
      params: {
        fields: [
          ...before.assembly.params.fields,
          { name: "phone", type: "text" },
          { name: "birthday", type: "date" },
        ],
      },
    });
    expect(saves(p)).toBe(1);
    expect(p.source("src/server/recipes.ts")).toContain(
      'export const Recipes = collection("recipes", { name: { required: true, type: "text" }, notes: { type: "text" }, servedOn: { type: "date" }, ' +
        'phone: { type: "text" }, birthday: { type: "date" } }, { title: "name" });',
    );
    const after = await read(p);
    expect(after.fields("recipes")).toEqual(["name", "notes", "servedOn", "phone", "birthday"]);
    expect(after.assembly.params.fields.map((row) => row.name)).toEqual([
      "name",
      "notes",
      "servedOn",
      "phone",
      "birthday",
    ]);
    const all = ["name", "notes", "servedOn", "phone", "birthday"];
    for (const [module, address] of [
      [MAIN, "list/columns"],
      [MAIN, "list/rowActions[0]/fields"],
      [MAIN, "actions[0]/fields"],
      [RECORD, "detail/fields"],
      [RECORD, "detail/actions[0]/fields"],
    ] as const) {
      expect(after.place("recipes", module, address), `${module} ${address}`).toEqual({
        class: "assembly",
        shows: all,
      });
    }
    expect([after.record(MAIN).overrides, after.record(RECORD).overrides]).toEqual([
      undefined,
      undefined,
    ]);
    expect(after.place("recipes", TABLE, "list/rowActions[0]/fields")).toEqual({
      class: "stored",
      shows: all,
    });
    expect(after.place("recipes", TABLE, "list/toolbarActions[0]/fields")).toEqual({
      class: "stored",
      shows: ["name", "notes", "servedOn"],
    });
    expect(after.place("recipes", TABLE, "list/columns")).toEqual({
      class: "stored",
      shows: ["name"],
    });
    expectOnlyPlaces(before, after, "recipes", TABLE, {
      "list/rowActions[0]/fields": PHONE_AND_BIRTHDAY_INPUTS,
    });
    // Switched off: the board's list of recipes keeps its one column, and the board is not written.
    expect(after.place("recipes", BOARD, "children[1]/children/columns")).toEqual({
      class: "stored",
      shows: ["name"],
    });
    expect(p.source(BOARD)).toBe(fixture.find((file) => file.path === BOARD)!.source);
  }, 240_000);

  it("a default list the request names starts on, and switched on it stores the columns it showed and the new one", async () => {
    const p = projectStack({ files: fixture });
    const before = await read(p);
    expect(before.place("contacts", CONTACTS, "list/columns")).toEqual({
      class: "default-list",
      shows: ["name", "email"],
    });
    const script: Script = {
      kind: "edit",
      rules: [
        picks("contacts"),
        ...finds("contacts", { phone: "text" }),
        {
          q: /existing collection contacts: does it say that the new fields should be shown in this place: ContactsCollectionPage in src\/Contacts\.tsx[^:]*: the fields it lists/u,
          pick: true,
        },
      ],
    };
    const rows = await requested(
      p,
      script,
      "add a phone field to contacts and show it in the contacts list",
    );
    const places = await answered(p, rows, valuesOf(rows));
    expect(switches(places).on).toEqual([
      "the list of GridElement",
      "the list of ContactsCollectionPage",
      "the edit form of ContactsCollectionPage",
      "the create form of ContactsCollectionPage",
    ]);
    const saved = await answered(p, places, switched(places, "the list of ContactsCollectionPage"));
    expect([saved.next, saved.summary]).toEqual([
      { kind: "done" },
      "Changed contacts: added the fields phone (the list of ContactsCollectionPage: changed)",
    ]);
    expect(entriesOf(p)).toEqual([
      `instance.update ${before.record("src/contacts.ts").id}`,
      `instance.update ${before.record(CONTACTS).id}`,
    ]);
    expect(saves(p)).toBe(1);
    const after = await read(p);
    expect(after.fields("contacts")).toEqual(["name", "email", "phone"]);
    expect(after.place("contacts", CONTACTS, "list/columns")).toEqual({
      class: "stored",
      shows: ["name", "email", "phone"],
    });
    // The list stored no columns before: it stores the two it showed, then the new one.
    expectOnlyPlaces(before, after, "contacts", CONTACTS, { "list/columns": [column("phone")] }, [
      column("name"),
      column("email"),
    ]);
    // The forms were switched off.
    expect(after.place("contacts", CONTACTS, "list/rowActions[0]/fields")).toEqual({
      class: "stored",
      shows: ["name", "email"],
    });
  }, 240_000);

  it("a collection and an element are saved in one revision: the declaration's fields and the element's text", async () => {
    const p = projectStack({ files: fixture });
    const heading = '[\\s\\S]*The thing: the element "Home" <h1> ';
    const script: Script = {
      kind: "edit",
      rules: [
        SEVERAL,
        count("two"),
        adds("tags"),
        ...finds("tags", { phone: "text" }),
        {
          q: new RegExp(
            `^Does the latest request ask to change this existing thing\\?${heading}`,
            "u",
          ),
          pick: true,
        },
        { q: new RegExp(`Change the text an existing element shows${heading}`, "u"), pick: true },
        {
          q: new RegExp(`which phrase of the request is the new text${heading}`, "u"),
          pick: '"Welcome"',
        },
        {
          q: /Which of the element's texts does it change/u,
          pick: /^The text written inside the element/u,
        },
      ],
    };
    // The page component renders once (its route at "/" is its one use): after the review come the collection's forms, with no scope question.
    const rows = await p.ask(
      scriptedClassifier(script),
      projectTurn('add a phone field to tags and make the heading say "Welcome"'),
    );
    recorded(rows);
    expect(purposes(rows).at(-1)).toBe("classifier-edit-review");
    expect(rows.pending).toMatchObject({
      question: "Which fields should be added to collection tags? It already has: label",
      form: { step: "rows", values: { fields: [{ name: "phone", kind: "text" }] } },
    });
    expect(p.operations).toEqual([]);
    // No place lists the fields of tags: the places step is a confirmation.
    const confirm = await answered(p, rows, valuesOf(rows));
    expect(confirm.pending).toMatchObject({
      question: "Add these fields to collection tags?",
      form: {
        kind: "confirm",
        approve: "Add the fields",
        reject: "Cancel",
        summary: "Adding the field phone to collection tags. No place lists its fields.",
      },
    });
    const saved = await answered(p, confirm, "approve");
    expect([saved.next, saved.summary]).toEqual([
      { kind: "done" },
      'Changed tags: added the fields phone; "Home" <h1> in Home (src/app.tsx): text: "Welcome"',
    ]);
    // The collection's write, then the element edit.
    expect(p.operations).toEqual(["application-write"]);
    expect(
      p.requests[0]!.applicationWrite!.operations.map((entry) =>
        entry.kind === "nf-edit"
          ? [
              (entry.nfEdit.operations as readonly { kind: string }[]).map(
                (operation) => operation.kind,
              ),
              entry.nfEdit.scope,
            ]
          : entry.kind,
      ),
    ).toEqual([
      [["collection.field.add"], undefined],
      [["jsx.content.set"], undefined],
    ]);
    expect(saves(p)).toBe(1);
    expect(p.source("src/notes.ts")).toBe(
      BASE[1]!.source.replace(
        '  label: { type: "text", required: true },\n',
        '  label: { type: "text", required: true },\n  phone: { type: "text" },\n',
      ),
    );
    expect(p.source()).toMatch(/<h1>\s*Welcome\s*<\/h1>/u);
    expect((await read(p)).fields("tags")).toEqual(["label", "phone"]);
  }, 240_000);

  it("a required field with a default and date fields are saved in the declaration of each owner, a date default as its UTC midnight", async () => {
    const due = Date.UTC(2026, 2, 1);
    // A source declaration is written as the rows give it. A `Collection` instance's slot and an assembly's
    // parameter reach the filler as canonical JSON: a descriptor's members are sorted, and so are the new
    // fields of the instance's slot, which is an object; the assembly's parameter is a list and keeps the rows' order.
    const declared: Readonly<
      Record<
        string,
        { readonly path: string; readonly source: string; readonly order: readonly string[] }
      >
    > = {
      notes: {
        path: "src/notes.ts",
        order: ["priority", "due", "joined"],
        source: `  pinned: { type: "boolean" },\n  priority: { type: "number", required: true, default: 3 },\n  due: { type: "date", default: ${due} },\n  joined: { type: "date", required: true, default: 0 },\n}, { title: "body" });`,
      },
      contacts: {
        path: "src/contacts.ts",
        order: ["due", "joined", "priority"],
        source: `email: { type: "text" }, due: { default: ${due}, type: "date" }, joined: { default: 0, required: true, type: "date" }, priority: { default: 3, required: true, type: "number" } }, { title: "name" });`,
      },
      recipes: {
        path: "src/server/recipes.ts",
        order: ["priority", "due", "joined"],
        source: `servedOn: { type: "date" }, priority: { default: 3, required: true, type: "number" }, due: { default: ${due}, type: "date" }, joined: { default: 0, required: true, type: "date" } }, { title: "name" });`,
      },
    };
    for (const [collection, declaration] of Object.entries(declared)) {
      const p = projectStack({ files: fixture });
      const script: Script = {
        kind: "edit",
        rules: [
          picks(collection),
          {
            q: /with a field "priority" \(priority\): does the request say that field is required/u,
            pick: true,
          },
          ...finds(collection, { priority: "number", due: "date" }),
        ],
      };
      const rows = await requested(
        p,
        script,
        `add a required priority number and a due date to ${collection}`,
      );
      expect(valuesOf(rows), collection).toEqual({
        fields: [
          { name: "priority", kind: "number", required: true },
          { name: "due", kind: "date" },
        ],
      });
      // The classifier read no default: the form does not pass until the user gives the required field one.
      expect(
        checkClassifierFormValue(rows.pending!, valuesOf(rows) as JsonValue),
        collection,
      ).toEqual([
        {
          path: ["fields", 0, "default"],
          expected: "a default: a required field needs a value for the records that already exist",
        },
      ]);
      const places = await answered(p, rows, {
        fields: [
          { name: "priority", kind: "number", required: true, default: "3" },
          { name: "due", kind: "date", default: "2026-03-01" },
          { name: "joined", kind: "date", required: true },
        ],
      });
      const saved = await answered(p, places, switched(places));
      expect([saved.next, saved.summary], collection).toEqual([
        { kind: "done" },
        `Changed ${collection}: added the fields priority, due, joined`,
      ]);
      expect(saves(p), collection).toBe(1);
      expect(p.source(declaration.path), collection).toContain(declaration.source);
      const after = await read(p);
      expect(after.fields(collection).slice(-3), collection).toEqual(declaration.order);
      expect(
        [
          after.descriptor(collection, "priority"),
          after.descriptor(collection, "due"),
          after.descriptor(collection, "joined"),
        ],
        collection,
      ).toMatchObject([
        { type: "number", required: true, default: 3 },
        { type: "date", default: due },
        { type: "date", required: true, default: 0 },
      ]);
    }
  }, 240_000);
});

// Last in the file: it reads what the turns above sent over the request port.
describe("the request port", () => {
  it("carries both targets' catalog sessions and every catalog member as structured clones", async () => {
    // No turn above reads an expression slot (only an element construction does), so this reads
    // one directly over a program target's session.
    const h = await harness();
    const target = { kind: "program" as const, programId: PROGRAM };
    const port = await programClassifierCatalog(() => h.service)({
      target,
      observed: await h.host.observe(target, "clone-coverage", "draft"),
    });
    if ("refused" in port) throw new Error(JSON.stringify(port));
    try {
      const listed = await port.list();
      if ("refused" in listed) throw new Error(JSON.stringify(listed));
      // This program has no collection, so no slot reads as an expression: the read crosses and
      // answers none.
      const entry = listed[0]!;
      const slots = await port.read(entry.template, {});
      if ("refused" in slots) throw new Error(JSON.stringify(slots));
      expect(await port.expressionSlot(entry.template, slots[0]!.id, {})).toBeUndefined();
    } finally {
      port.close?.();
    }
    expect([...crossedClassifierMembers()]).toEqual(
      expect.arrayContaining([
        "observe",
        "mutate",
        "openCatalog:program",
        "openCatalog:project",
        "closeCatalog",
        ...CLASSIFIER_CATALOG_MEMBERS_V1.map((member) => `catalog.${member}`),
      ]),
    );
  });
});
