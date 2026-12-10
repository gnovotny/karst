// `karst/programs`: the release export re-exports this module, and chat's question
// forms and Helm's workspace tools import it by package name. It holds no module state and only
// reads the page-global provider, so each bundle that inlines it (the release `karst/helm`
// export, the standalone panel) behaves as one copy.
import { createComponent, type Element as SolidElement } from "solid-js";
import { selectedProvider, type ProgramProps } from "./provider.js";

function FallbackOnly(props: ProgramProps): SolidElement {
  return props.fallback as SolidElement;
}

/** One component owner on server and client, preserving hydration identity. */
export function Program(props: ProgramProps): SolidElement {
  if (props.question !== undefined) {
    if (
      props.question === null ||
      typeof props.question !== "object" ||
      props.name !== undefined ||
      props.id !== undefined ||
      props.entry !== undefined ||
      props.props !== undefined ||
      props.repair !== undefined ||
      props.ref !== undefined
    ) {
      throw new TypeError("Program question excludes name, id, entry, props, repair and ref");
    }
  } else if (
    (props.name === undefined) === (props.id === undefined) ||
    (props.name !== undefined &&
      (typeof props.name !== "string" ||
        props.name.length === 0 ||
        new TextEncoder().encode(props.name).byteLength > 128)) ||
    (props.id !== undefined && (typeof props.id !== "string" || props.id.trim().length === 0))
  ) {
    throw new TypeError("Program needs exactly one name (1..128 UTF-8 bytes) or id");
  }
  return createComponent(selectedProvider()?.Program ?? FallbackOnly, props);
}

export type {
  ProgramProps,
  ProgramHandle,
  ProgramsProviderV7,
  GenerateOptions,
  RunQuestion,
  GenerateResult,
  StatusResult,
  CancelResult,
  RepairResult,
  SaveResult,
  ReleaseResult,
  ProgramsRefusal,
} from "./provider.js";
