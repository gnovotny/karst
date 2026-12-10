import type { BindingRef, NfExecutionProfile, RelaxedNfExecutionProfile } from "./nf";
import type { InterpreterExecutionDefaults, InterpreterProfile } from "./execution-selection";

/** Fixed source-selected profile; importer profiles never specialize modules. */
export interface SharedModuleProfile {
  readonly modulePath: string;
  readonly profile: "relaxed" | "strict";
}

export interface SharedHostBinding {
  readonly slot: string;
  readonly installedLibraryId: string;
  readonly specifier: string;
  readonly exportName: string;
  readonly profile: "relaxed" | "strict";
  readonly operation: "call" | "data" | "live";
  readonly adapter: "strict-data/v1" | "relaxed-live/v1";
}

export interface SharedCallGrant {
  readonly from: BindingRef;
  readonly to: BindingRef;
  readonly targetNodeId: string;
  readonly operation: "call";
  readonly adapter: "strict-data/v1";
}

/** Source-owner independent, complete material covered by execution identity. */
export interface SharedNfExecutionProfile {
  readonly id: "unified-interpreter/v1";
  readonly projection: "client" | "server";
  readonly sourceOwner: "project" | "program";
  readonly defaults: InterpreterExecutionDefaults;
  readonly programProfile: InterpreterProfile | null;
  readonly modules: readonly SharedModuleProfile[];
  readonly relaxed: RelaxedNfExecutionProfile;
  readonly strict: NfExecutionProfile;
  readonly hostBindings: readonly SharedHostBinding[];
  readonly callGrants: readonly SharedCallGrant[];
}
