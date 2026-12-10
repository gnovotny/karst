import {
  type DecodedNfUnitV1,
  type NfDiagnostic,
  type NfRecordView,
  type NfRecordV1,
} from "@karst/nf-core";
import type { NfRecordId } from "@karst/atlas";

import { projectInvariantDiagnostic } from "./link-support";
import { assembleNfRecordView, NfViewError } from "./record-view";
import { retainAdmittedNfRecord } from "./host-qualification";

export type NfAdmissionResult =
  | { readonly ok: true; readonly record: AdmittedNfRecord }
  | { readonly ok: false; readonly diagnostics: readonly NfDiagnostic[] };

declare const admittedNfRecordBrand: unique symbol;
export interface AdmittedNfRecord {
  readonly id: NfRecordId;
  readonly [admittedNfRecordBrand]: true;
}

export interface NfRecordViewAdmission {
  readonly record: NfRecordV1;
  /** The record's id as the issuer computed it; never recomputed here. */
  readonly id: NfRecordId;
  /** Decoded units by path; their nodes become the view's module bodies by reference. */
  readonly units: ReadonlyMap<string, DecodedNfUnitV1>;
}

/**
 * The sole admission entry. Assembles the view of a decoded record and
 * its decoded units by reference, deep-freezes it in place (the inputs are owned decoded or
 * prepared values, so there is no `structuredClone`) and mints the opaque handle. It checks only
 * the view's structural consistency (`assembleNfRecordView`); it does not relink, encode
 * or hash: the issuer prepared, encoded and hashed the units and record.
 */
export function admitNfRecordView(input: NfRecordViewAdmission): NfAdmissionResult {
  let view: NfRecordView;
  try {
    view = assembleNfRecordView(input.record, input.units);
  } catch (error) {
    if (!(error instanceof NfViewError)) throw error;
    return { ok: false, diagnostics: Object.freeze([projectInvariantDiagnostic()]) };
  }
  return {
    ok: true,
    record: retainAdmittedNfRecord(input.id, view, input.record.units),
  };
}
