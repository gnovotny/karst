import { uvarint } from "@karst/crypto";
import type { FinalProjectHeadRefV2 } from "./final-project-transition-codecs";

export interface WorkspaceRevisionRef {
  readonly attachmentId: string;
  readonly bindingIncarnation: number;
  readonly generation: number;
  readonly contentId: string;
}

export interface CandidateKey {
  readonly workspace: WorkspaceRevisionRef;
  readonly head: FinalProjectHeadRefV2;
  readonly derivationFingerprint: string;
}

export type CandidateKeyDimension =
  | "head-session"
  | "head-wal-epoch"
  | "head-seq"
  | "head-project"
  | "workspace-attachment"
  | "workspace-incarnation"
  | "workspace-generation"
  | "workspace-content"
  | "derivation-fingerprint";

function appendHeadRefMismatch(
  expected: FinalProjectHeadRefV2,
  actual: FinalProjectHeadRefV2,
  mismatch: CandidateKeyDimension[],
): void {
  if (expected.sessionId !== actual.sessionId) mismatch.push("head-session");
  if (expected.walEpoch !== actual.walEpoch) mismatch.push("head-wal-epoch");
  if (expected.seq !== actual.seq) mismatch.push("head-seq");
  if (expected.projectId !== actual.projectId) mismatch.push("head-project");
}

function appendWorkspaceRevisionRefMismatch(
  expected: WorkspaceRevisionRef,
  actual: WorkspaceRevisionRef,
  mismatch: CandidateKeyDimension[],
): void {
  if (expected.attachmentId !== actual.attachmentId) mismatch.push("workspace-attachment");
  if (expected.bindingIncarnation !== actual.bindingIncarnation) {
    mismatch.push("workspace-incarnation");
  }
  if (expected.generation !== actual.generation) mismatch.push("workspace-generation");
  if (expected.contentId !== actual.contentId) mismatch.push("workspace-content");
}

export function sameHeadRef(
  expected: FinalProjectHeadRefV2,
  actual: FinalProjectHeadRefV2,
): boolean {
  const mismatch: CandidateKeyDimension[] = [];
  appendHeadRefMismatch(expected, actual, mismatch);
  return mismatch.length === 0;
}

export function sameWorkspaceRevisionRef(
  expected: WorkspaceRevisionRef,
  actual: WorkspaceRevisionRef,
): boolean {
  const mismatch: CandidateKeyDimension[] = [];
  appendWorkspaceRevisionRefMismatch(expected, actual, mismatch);
  return mismatch.length === 0;
}

export function candidateKeyMismatch(
  expected: CandidateKey,
  actual: CandidateKey,
): readonly CandidateKeyDimension[] {
  const mismatch: CandidateKeyDimension[] = [];
  appendHeadRefMismatch(expected.head, actual.head, mismatch);
  appendWorkspaceRevisionRefMismatch(expected.workspace, actual.workspace, mismatch);
  if (expected.derivationFingerprint !== actual.derivationFingerprint) {
    mismatch.push("derivation-fingerprint");
  }
  return Object.freeze(mismatch);
}

export function sameCandidateKey(expected: CandidateKey, actual: CandidateKey): boolean {
  return candidateKeyMismatch(expected, actual).length === 0;
}

const ENCODER = new TextEncoder();

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function lengthPrefixed(value: string): Uint8Array {
  const bytes = ENCODER.encode(value);
  return concatBytes([uvarint(bytes.length), bytes]);
}

function encodeHeadRef(head: FinalProjectHeadRefV2): Uint8Array {
  return concatBytes([
    lengthPrefixed(head.sessionId),
    lengthPrefixed(head.walEpoch),
    uvarint(head.seq),
    lengthPrefixed(head.projectId),
  ]);
}

function encodeWorkspaceRevisionRef(workspace: WorkspaceRevisionRef): Uint8Array {
  return concatBytes([
    lengthPrefixed(workspace.attachmentId),
    uvarint(workspace.bindingIncarnation),
    uvarint(workspace.generation),
    lengthPrefixed(workspace.contentId),
  ]);
}

export function encodeCandidateKey(candidateKey: CandidateKey): Uint8Array {
  return concatBytes([
    encodeHeadRef(candidateKey.head),
    encodeWorkspaceRevisionRef(candidateKey.workspace),
    lengthPrefixed(candidateKey.derivationFingerprint),
  ]);
}
