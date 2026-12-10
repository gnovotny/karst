/** A sealed assembly record and its one-line source marker, for suites that need a module holding one. The record resolves through `FIXTURE_CATALOG_RECORDS`. */
import {
  assemblyMarkerBodyV1,
  assemblyRecordSealV1,
  instanceMarkerBodyV1,
  type AssemblyRecordV1,
  type InstanceRecordV1,
} from "@karst/nf-core";

import { registerFixtureRecord } from "./catalog-records";

export function assemblyRecordFixture(
  id = "a:fixture",
  params: AssemblyRecordV1["params"] = { collection: "issues" },
): AssemblyRecordV1 {
  const fields = {
    id,
    blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
    params,
    parts: {
      main: {
        state: "present",
        instance: "i:fixture",
        placement: { kind: "route", path: "/issues" },
      },
      create: { state: "off" },
      collection: { state: "borrowed" },
    },
    borrowed: { collection: "issues" },
  } as const;
  const record = { ...fields, seal: assemblyRecordSealV1(fields) };
  registerFixtureRecord(record);
  return record;
}

/** The one-line marker naming `record`; the record resolves through `FIXTURE_CATALOG_RECORDS`. */
export const assemblyMarker = (record: AssemblyRecordV1 = assemblyRecordFixture()): string =>
  `/** ${assemblyMarkerBodyV1(record.id, registerFixtureRecord(record))} */`;

/** A template-instance record with a placeholder seal (the lift does not check seals). */
export const instanceRecordFixture = (
  id = "i:fixture",
  fills: InstanceRecordV1["fills"] = {},
): InstanceRecordV1 => ({
  id,
  item: "library:RecordList",
  version: `v:${"a".repeat(32)}`,
  seal: `b3:${"b".repeat(32)}`,
  fills,
});

/** The one-line marker naming `record`; the record resolves through `FIXTURE_CATALOG_RECORDS`. */
export const instanceMarker = (record: InstanceRecordV1 = instanceRecordFixture()): string =>
  `/** ${instanceMarkerBodyV1(record.id, registerFixtureRecord(record))} */`;
