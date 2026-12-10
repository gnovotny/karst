/** Reads the facts tests assert from a program client successor message (bytes or a parsed answer). */
import {
  decodeNfSuccessorV1,
  type DecodedNfSuccessorV1,
  type NfExchangeBindingV1,
} from "@karst/nf-core";

type ProgramClientBinding = Extract<NfExchangeBindingV1, { readonly kind: "program-client" }>;

export interface ProgramSuccessorFacts {
  readonly decoded: DecodedNfSuccessorV1;
  readonly binding: ProgramClientBinding;
  /** Cross-host rows of the carried units, by local slot. */
  readonly crossHostLinks: readonly { readonly localSlot: string; readonly entryId: string }[];
}

export function programSuccessorFacts(
  message: Uint8Array | string | object,
): ProgramSuccessorFacts {
  const decoded = decodeNfSuccessorV1(message, { verify: "issuer" });
  if (decoded.binding.kind !== "program-client")
    throw new TypeError(`not a program client message: ${decoded.binding.kind}`);
  const crossHostLinks = decoded.units
    .flatMap((unit) =>
      unit.unit.crossHost.map((row) => ({ localSlot: row.localSlot, entryId: row.entryId })),
    )
    .sort((left, right) =>
      left.localSlot < right.localSlot ? -1 : left.localSlot > right.localSlot ? 1 : 0,
    );
  return { decoded, binding: decoded.binding, crossHostLinks };
}
