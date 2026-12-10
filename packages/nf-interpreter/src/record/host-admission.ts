/**
 * The record admission and host qualification a serving host runs, without the package entry's
 * record preparation and shared runtime. Every name is also the package entry's.
 */
export { admitNfRecordView, type AdmittedNfRecord } from "./admission";
export {
  admittedNfClaimOwnerV1,
  createNfHostUnitStore,
  keepNfHostUnitValue,
  nfHostUnitValue,
  qualifyNfRecordForHost,
  type NfHostUnitStore,
  type QualifiedSharedNfExecution,
} from "./host-qualification";
export { createSharedHostBindingRegistry, type SharedHostBindingRegistry } from "./shared-bindings";
