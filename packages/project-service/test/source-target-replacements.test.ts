import { expect, test, vi } from "vitest";
import type {
  SourceTargetBasisV1,
  TargetSourceFileV1,
} from "@karst/authoring-surface/source-target-contract";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import {
  createSourceTargetToolSurfaceV1,
  sourceTargetToolSpecsV1,
} from "@karst/authoring-surface/source-target-tools";
import { sourceTargetHostFixture } from "./source-target-host-fixture.js";
import { fixtureSnapshotV1 } from "./helpers/source-target-snapshot.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
  prepareSourceTargetCandidateV1,
  type SourceTargetAdapterV1,
  type SourceTargetSaveOutcomeV1,
} from "../src/source-target-authoring.js";
import { invocationLogV1 } from "./helpers/invocation-log.js";

const target = { kind: "project" } as const;
const path = "src/app.tsx";
const initial = [{ path, source: 'const create = "title";\nconst edit = "title";\n' }];
const invocation = (n: number) => `ati1_b3:${n.toString(16).padStart(32, "0")}` as const;
function harness() {
  let files: readonly TargetSourceFileV1[] = initial;
  let proposed = files;
  let seq = 0;
  let uncertain = false;
  let saved: SourceTargetSaveOutcomeV1 | null = null;
  const basis = (): SourceTargetBasisV1 => ({
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
      },
      head: {
        sessionId: "replace",
        walEpoch: "epoch",
        seq,
        projectId: `npr2_b3:${"c".repeat(32)}`,
      },
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  });
  const prepare = vi.fn<SourceTargetAdapterV1["prepare"]>(async (candidate) => {
    proposed = candidate.files;
    if (proposed.some((file) => file.source.includes("BAD")))
      return {
        kind: "refused",
        diagnostics: [
          {
            code: "KST_INTERNAL_FAULT",
            fault: "system",
            message: "fixture admission refusal",
            repair: { id: "report-system-fault" },
          },
        ],
      };
    return { kind: "prepared", plan: { source: true } };
  });
  const log = invocationLogV1();
  const save = vi.fn<SourceTargetAdapterV1["save"]>(async (_plan, options) => {
    files = proposed;
    seq++;
    saved = { kind: "saved", basis: basis() };
    log.record(options, basis());
    return uncertain ? { kind: "uncertain", diagnostics: [] } : saved;
  });
  const adapter: SourceTargetAdapterV1 = {
    snapshot: async () => fixtureSnapshotV1(files, { target, basis: basis() }),
    allowsWrite: (name) => name.startsWith("src/"),
    prepare,
    save,
    ...log.lookups,
    heads: async () => null,
    ended: async () => null,
  };
  const backing = createMemorySourceTargetAuthoringBackingV1();
  const start = () => {
    const coordinator = createSourceTargetAuthoringCoordinatorV1({ target, adapter, backing });
    const surface = createSourceTargetToolSurfaceV1({
      host: createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) }),
    });
    return { coordinator, surface };
  };
  return {
    ...start(),
    start,
    prepare,
    save,
    accepted: () => files,
    loseReply: () => {
      uncertain = true;
    },
  };
}
const edit = (oldText: string, newText: string, expectedMatches = 2) => ({
  files: [
    {
      kind: "replace",
      path,
      replacements: [{ oldText, newText, replaceAll: true, expectedMatches }],
    },
  ],
});
const request = (n: number, grammar: unknown) => ({
  invocationId: invocation(n),
  attachmentKey: "conversation",
  adapter: SOURCE_EDIT_ADAPTER_V2,
  request: grammar,
});
const counts = (changed = 2) => [{ path, replacement: 0, matches: 2, changed }];
const context = (n: number) => ({
  revision: 1 as const,
  transport: "mcp" as const,
  invocationId: invocation(n),
  attachment: { revision: 1 as const, client: "other" as const, key: "conversation" },
});
/** The whole result; the model's text omits its envelope. */
const unwrap = (value: unknown) =>
  (value as { structuredContent: Record<string, any> }).structuredContent;

test("Program creation on the project target explains both failed requests without changing source", async () => {
  const h = harness();
  const files = [
    {
      kind: "write",
      path: "karst-programs/tiny-counter/index.tsx",
      source: "export default function TinyCounter() { return <p>0</p>; }\n",
    },
  ];
  const before = await h.coordinator.observe("conversation");
  const misplaced = unwrap(
    await h.surface.call("source_edit", { files, metadata: { title: "Add counter" } }, context(10)),
  );
  expect(misplaced).toMatchObject({
    status: "refused",
    diagnostics: [
      {
        code: "KST_PROGRAM_SOURCE_INVALID",
        repair: {
          id: "fix-program-paths",
          params: { reason: "outside-program", path: files[0]!.path },
        },
      },
    ],
  });
  expect(misplaced.diagnostics[0].message).toContain('target:{kind:"program"}');
  expect(misplaced.diagnostics[0].message).toContain(
    'basis:{kind:"program",intent:"create",head:null}',
  );
  expect(misplaced.diagnostics[0].message).toContain("omit metadata");
  const mismatched = unwrap(
    await h.surface.call(
      "source_edit",
      {
        files,
        basis: { kind: "program", intent: "create", head: null, persistence: "durable" },
      },
      context(11),
    ),
  );
  expect(mismatched).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: {
          id: "fix-source-request",
          params: {
            component: "source_edit",
            reason: "request-shape",
            field: "target",
            expected: 'target:{kind:"program"}',
          },
        },
      },
    ],
  });
  expect(mismatched.diagnostics[0].message).toContain('target:{kind:"program"}');
  expect(await h.coordinator.observe("conversation")).toEqual(before);
  expect(h.accepted()).toEqual(initial);
  expect(h.prepare).not.toHaveBeenCalled();
  expect(h.save).not.toHaveBeenCalled();
});

test("the advertised program-create example saves on its own target in one call", async () => {
  const description = sourceTargetToolSpecsV1({ protocols: ["source-edit"] }).find(
    (spec) => spec.name === "source_edit",
  )!.description;
  const example = description.match(/Program create example:\n```json\n([^]*?)\n```/u)?.[1];
  expect(example).toBeDefined();
  const args = JSON.parse(example!);
  const h = sourceTargetHostFixture("hello-view");
  const surface = createSourceTargetToolSurfaceV1({
    host: h.sourceTargetHost,
    protocols: ["source-edit"],
  });
  expect(unwrap(await surface.call("source_edit", args, context(12)))).toMatchObject({
    status: "saved",
    target: h.target,
    persistence: "durable",
    diagnostics: [],
  });
  expect((await h.coordinator.observe("conversation")).files).toEqual(
    args.files.map(({ path, source }: { path: string; source: string }) => ({ path, source })),
  );
});

test("source_edit returns exact literal counts; a save of unknown outcome recovers its revision without them", async () => {
  const h = harness();
  const counted = await h.coordinator.mutate(request(5, edit("title", "heading")));
  expect(counted).toMatchObject({ status: "saved", replacements: counts() });
  expect(await h.start().coordinator.mutate(request(5, edit("title", "heading")))).toEqual(counted);
  h.loseReply();
  const changed = await h.coordinator.mutate(request(1, edit("heading", "title field")));
  expect(changed.status).toBe("uncertain");
  const restarted = h.start();
  // The commit point names the revision; the counts were in the lost reply only.
  const recovered = await restarted.coordinator.recover(invocation(1));
  expect(recovered).toMatchObject({ status: "saved" });
  expect(recovered).not.toHaveProperty("replacements");
  expect(await restarted.coordinator.mutate(request(1, edit("heading", "title field")))).toEqual(
    recovered,
  );
  expect(h.save).toHaveBeenCalledTimes(2);
  expect(h.accepted()[0]!.source).toBe(initial[0]!.source.replaceAll("title", "title field"));
  // Exercise the served JSON schema/result path as well as the coordinator's typed result.
  const wire = await restarted.surface.call("source_edit", edit("title field", "title field"), {
    revision: 1,
    transport: "mcp",
    invocationId: invocation(2),
    attachment: { revision: 1, client: "other", key: "conversation" },
  });
  const reply = wire as { structuredContent: unknown };
  expect(reply.structuredContent).toMatchObject({
    status: "unchanged",
    replacements: [{ path, replacement: 0, matches: 0, changed: 0, skipped: "identical" }],
    diagnostics: [{ code: "KST_REPLACEMENT_SKIPPED" }],
  });
});

test("a skipped replacement saves the rest of the call with a notice, and its retry repeats it", async () => {
  const h = harness();
  const grammar = {
    files: [
      {
        kind: "replace",
        path,
        replacements: [
          { oldText: "const create", newText: "const make" },
          { oldText: '"title"', newText: '"title"' },
        ],
      },
    ],
  };
  const saved = unwrap(await h.surface.call("source_edit", grammar, context(20)));
  expect(saved).toMatchObject({
    status: "saved",
    replacements: [
      { path, replacement: 0, matches: 1, changed: 1 },
      { path, replacement: 1, matches: 0, changed: 0, skipped: "identical" },
    ],
    diagnostics: [
      {
        code: "KST_REPLACEMENT_SKIPPED",
        fault: "user",
        file: path,
        message:
          "Skipped the 2nd replacement for src/app.tsx: its oldText equals its newText, so it changes nothing. The rest of this call was applied.",
        repair: {
          id: "check-skipped-replacement",
          params: { path, replacement: 1, reason: "identical" },
        },
      },
    ],
  });
  expect(h.accepted()[0]!.source).toBe(initial[0]!.source.replace("const create", "const make"));
  // A retry is answered from the stored invocation, notice included.
  expect(unwrap(await h.start().surface.call("source_edit", grammar, context(20)))).toEqual(saved);
});

test("copies of one replacement, one per match, save as one replaceAll with a notice, and its retry repeats it", async () => {
  const h = harness();
  const copy = { oldText: '"title"', newText: '"name"' };
  const grammar = { files: [{ kind: "replace", path, replacements: [copy, copy] }] };
  const saved = unwrap(await h.surface.call("source_edit", grammar, context(22)));
  expect(saved).toMatchObject({
    status: "saved",
    replacements: [
      { path, replacement: 0, matches: 2, changed: 2 },
      { path, replacement: 1, matches: 0, changed: 0, skipped: "merged", by: 0 },
    ],
    diagnostics: [
      {
        code: "KST_REPLACEMENT_SKIPPED",
        repair: { params: { path, replacement: 1, reason: "merged", by: 0 } },
      },
    ],
  });
  expect(h.accepted()[0]!.source).toBe(initial[0]!.source.replaceAll('"title"', '"name"'));
  expect(unwrap(await h.start().surface.call("source_edit", grammar, context(22)))).toEqual(saved);
});

test("a replacement the dirty draft already made where the saved file holds its oldText is skipped", async () => {
  const h = harness();
  const create = { oldText: 'const create = "title"', newText: 'const create = "name"' };
  const grammar = (...replacements: unknown[]) => ({
    files: [{ kind: "replace", path, replacements }],
  });
  expect(
    await h.coordinator.mutate({ ...request(23, grammar(create)), draftOnly: true }),
  ).toMatchObject({ status: "drafted" });
  const saved = unwrap(
    await h.surface.call(
      "source_edit",
      grammar(create, { oldText: 'const edit = "title"', newText: 'const edit = "name"' }),
      context(24),
    ),
  );
  expect(saved).toMatchObject({
    status: "saved",
    replacements: [
      { path, replacement: 0, matches: 0, changed: 0, skipped: "drafted" },
      { path, replacement: 1, matches: 1, changed: 1 },
    ],
    diagnostics: [
      {
        code: "KST_REPLACEMENT_SKIPPED",
        repair: { params: { path, replacement: 0, reason: "drafted" } },
      },
    ],
  });
  expect(h.accepted()[0]!.source).toBe(initial[0]!.source.replaceAll('"title"', '"name"'));
});

test("only a dirty draft's match context carries the saved files", async () => {
  const draftFile = { path, source: 'const create = "name";\nconst edit = "title";\n' };
  const contexts: unknown[] = [];
  // The source_edit adapter, recording the context each preparation is given.
  const adapter = {
    ...SOURCE_EDIT_ADAPTER_V2,
    parseRequest: (request: Readonly<Record<string, unknown>>) => {
      const parsed = SOURCE_EDIT_ADAPTER_V2.parseRequest(request);
      if (!parsed.ok) return parsed;
      return {
        ...parsed,
        prepare: (source: Parameters<typeof parsed.prepare>[0], context?: unknown) => {
          contexts.push(context);
          return parsed.prepare(source, context as Parameters<typeof parsed.prepare>[1]);
        },
      };
    },
  };
  const create = { oldText: 'const create = "title"', newText: 'const create = "name"' };
  const prepare = (files: typeof initial, dirty: boolean, replacement: unknown) =>
    prepareSourceTargetCandidateV1({
      snapshot: {
        entryModule: path,
        target,
        basis: undefined as never,
        files: initial,
        context: initial,
        roster: undefined as never,
        comments: [],
        norm: undefined as never,
      },
      files,
      dirty,
      adapter,
      targetAdapter: { allowsWrite: () => true } as never,
      request: {
        files: [
          {
            kind: "replace",
            path,
            replacements: [replacement],
          },
        ],
      },
    });
  // A clean draft is the saved revision: it gets no saved files.
  const reverse = { oldText: create.newText, newText: create.oldText };
  expect(await prepare(initial, false, reverse)).toMatchObject({ kind: "refused" });
  expect(contexts.at(-1)).toEqual({ draft: initial });
  // Without the replacement's oldText in the call's starting file, the dirty draft skips it.
  expect(await prepare([draftFile], true, create)).toMatchObject({
    kind: "unchanged",
    replacements: [{ path, replacement: 0, skipped: "drafted" }],
  });
  expect(contexts.at(-1)).toEqual({ draft: [draftFile], saved: initial });
});

test("a zero-match refusal names the other draft file that holds the oldText", async () => {
  const h = harness();
  const other = { kind: "write", path: "src/other.ts", source: 'export const label = "name";\n' };
  expect(
    unwrap(await h.surface.call("source_edit", { files: [other] }, context(21))),
  ).toMatchObject({ status: "saved" });
  const refused = unwrap(
    await h.surface.call(
      "source_edit",
      {
        files: [
          {
            kind: "replace",
            path,
            replacements: [{ oldText: 'label = "name"', newText: 'label = "title"' }],
          },
        ],
      },
      context(22),
    ),
  );
  expect(refused).toMatchObject({
    status: "refused",
    diagnostics: [
      {
        code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
        message: expect.stringMatching(
          /^The 1st replacement for src\/app\.tsx: oldText is not in the file\. src\/other\.ts holds this oldText\. If you meant that file, send this replacement again under its path\. /u,
        ),
        repair: { params: { matches: 0, elsewhere: "src/other.ts" } },
      },
    ],
  });
});

test("a late count failure preserves both accepted source and the previous dirty draft", async () => {
  const h = harness();
  const drafted = await h.coordinator.mutate({
    ...request(3, edit("title", "field")),
    draftOnly: true,
  });
  expect(drafted).toMatchObject({ status: "drafted", replacements: counts() });
  const before = await h.coordinator.observe("conversation");
  const refusal = await h.coordinator.mutate(
    request(4, {
      files: [
        { kind: "write", path: "src/New.ts", source: "new source" },
        {
          kind: "replace",
          path,
          replacements: [
            { oldText: "field", newText: "next", replaceAll: true, expectedMatches: 2 },
            { oldText: "next", newText: "last", replaceAll: true, expectedMatches: 3 },
          ],
        },
      ],
    }),
  );
  expect(refusal).toMatchObject({
    status: "refused",
    diagnostics: [
      {
        code: "KST_REPLACEMENT_MATCH_COUNT_MISMATCH",
        repair: {
          params: {
            replacement: 1,
            input: "patch-scratch",
            matches: 2,
            expectedMatches: 3,
          },
        },
      },
    ],
  });
  expect(refusal).not.toHaveProperty("replacements");
  expect(await h.coordinator.observe("conversation")).toEqual(before);
  expect(h.accepted()).toEqual(initial);
  expect(h.prepare).not.toHaveBeenCalled();
  expect(h.save).not.toHaveBeenCalled();
});

test("admission refusal retains the entire bulk edit and its counts as drafted", async () => {
  const h = harness();
  const result = await h.coordinator.mutate(request(5, edit("title", "BAD")));
  expect(result).toMatchObject({ status: "drafted", replacements: counts() });
  expect((await h.coordinator.observe("conversation")).files[0]!.source).toBe(
    initial[0]!.source.replaceAll("title", "BAD"),
  );
  expect(h.accepted()).toEqual(initial);
  expect(h.save).not.toHaveBeenCalled();
  expect(await h.start().coordinator.recover(invocation(5))).toEqual(result);
});
