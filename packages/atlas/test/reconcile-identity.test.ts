import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, expectTypeOf, test } from "vitest";
import {
  candidateKeyMismatch,
  encodeCandidateKey,
  sameCandidateKey,
  sameHeadRef,
  sameWorkspaceRevisionRef,
  type CandidateKey,
  type CandidateKeyDimension,
  type WorkspaceRevisionRef,
} from "../src/reconcile-identity";

const finalId = (digit: string) => `npr2_b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;

test("candidate heads carry the final normalized project identity", () => {
  expectTypeOf<CandidateKey["head"]["projectId"]>().toEqualTypeOf<`npr2_b3:${string}`>();
});

const KEY: CandidateKey = {
  head: { sessionId: "session-a", walEpoch: "wal-a", seq: 7, projectId: finalId("1") },
  workspace: {
    attachmentId: "attachment-a",
    bindingIncarnation: 3,
    generation: 11,
    contentId: "src_a",
  },
  derivationFingerprint: "derive-a",
};

const CANDIDATE_KEY_DIMENSIONS = [
  "head-session",
  "head-wal-epoch",
  "head-seq",
  "head-project",
  "workspace-attachment",
  "workspace-incarnation",
  "workspace-generation",
  "workspace-content",
  "derivation-fingerprint",
] as const satisfies readonly CandidateKeyDimension[];

test("A→B→A head content does not reactivate an old key", () => {
  const repeated = { ...KEY, head: { ...KEY.head, seq: 9 } };
  expect(repeated.head.projectId).toBe(KEY.head.projectId);
  expect(sameCandidateKey(KEY, repeated)).toBe(false);
  expect(candidateKeyMismatch(KEY, repeated)).toEqual(["head-seq"]);
});

test("an identical resave remains a new workspace observation", () => {
  const resaved = { ...KEY, workspace: { ...KEY.workspace, generation: 12 } };
  expect(resaved.workspace.contentId).toBe(KEY.workspace.contentId);
  expect(candidateKeyMismatch(KEY, resaved)).toEqual(["workspace-generation"]);
});

test("restart invalidates capabilities without rewriting durable head identity", () => {
  const restarted = {
    ...KEY,
    workspace: { ...KEY.workspace, bindingIncarnation: 4, generation: 1 },
  };
  expect(restarted.head).toEqual(KEY.head);
  expect(candidateKeyMismatch(KEY, restarted)).toEqual([
    "workspace-incarnation",
    "workspace-generation",
  ]);
});

describe("candidate-key dimensions", () => {
  const remainingCases: readonly [CandidateKeyDimension, CandidateKey][] = [
    ["head-session", { ...KEY, head: { ...KEY.head, sessionId: "session-b" } }],
    ["head-wal-epoch", { ...KEY, head: { ...KEY.head, walEpoch: "wal-b" } }],
    ["head-project", { ...KEY, head: { ...KEY.head, projectId: finalId("2") } }],
    [
      "workspace-attachment",
      { ...KEY, workspace: { ...KEY.workspace, attachmentId: "attachment-b" } },
    ],
    ["workspace-content", { ...KEY, workspace: { ...KEY.workspace, contentId: "src_b" } }],
    ["derivation-fingerprint", { ...KEY, derivationFingerprint: "derive-b" }],
  ];

  test.each(remainingCases)("reports %s", (dimension, actual) => {
    expect(sameCandidateKey(KEY, actual)).toBe(false);
    expect(candidateKeyMismatch(KEY, actual)).toEqual([dimension]);
  });

  test("reports every mismatch in canonical order and freezes the result", () => {
    const actual: CandidateKey = {
      head: { sessionId: "session-b", walEpoch: "wal-b", seq: 8, projectId: finalId("2") },
      workspace: {
        attachmentId: "attachment-b",
        bindingIncarnation: 4,
        generation: 12,
        contentId: "src_b",
      },
      derivationFingerprint: "derive-b",
    };

    const mismatch = candidateKeyMismatch(KEY, actual);
    expect(mismatch).toEqual(CANDIDATE_KEY_DIMENSIONS);
    expect(Object.isFrozen(mismatch)).toBe(true);
  });
});

test("identity helpers compare fields rather than object serialization", () => {
  const reorderedHead: CandidateKey["head"] = {
    projectId: KEY.head.projectId,
    seq: KEY.head.seq,
    walEpoch: KEY.head.walEpoch,
    sessionId: KEY.head.sessionId,
  };
  const reorderedWorkspace: WorkspaceRevisionRef = {
    contentId: KEY.workspace.contentId,
    generation: KEY.workspace.generation,
    bindingIncarnation: KEY.workspace.bindingIncarnation,
    attachmentId: KEY.workspace.attachmentId,
  };
  const reorderedKey: CandidateKey = {
    derivationFingerprint: KEY.derivationFingerprint,
    workspace: reorderedWorkspace,
    head: reorderedHead,
  };

  expect(sameHeadRef(KEY.head, reorderedHead)).toBe(true);
  expect(sameWorkspaceRevisionRef(KEY.workspace, reorderedWorkspace)).toBe(true);
  expect(sameCandidateKey(KEY, reorderedKey)).toBe(true);
  expect(candidateKeyMismatch(KEY, reorderedKey)).toEqual([]);
});

test("exports the exact head-then-workspace candidate-key encoding", () => {
  const key: CandidateKey = {
    head: { sessionId: "s", walEpoch: "w", seq: 1, projectId: finalId("3") },
    workspace: {
      attachmentId: "a",
      bindingIncarnation: 2,
      generation: 3,
      contentId: "c",
    },
    derivationFingerprint: "d",
  };

  expect(Buffer.from(encodeCandidateKey(key)).toString("hex")).toBe(
    "0173017701286e7072325f62333a33333333333333333333333333333333333333333333333333333333333333330161020301630164",
  );
});
