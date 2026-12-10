import type { SlotId } from "@karst/atlas";

import type {
  EmitRevisionInput,
  EmitRevisionOutput,
  EmittedModule,
} from "../src/compile/contracts";
import { materializeClientLinkCompositionV1 } from "../src/compile/emit-revision-core";

/**
 * The delta modules the production link publishes for an emitted revision: one
 * self-registering module per registering slot. A patch loader lands those whose hash changed.
 */
export async function linkedDeltas(
  input: Pick<EmitRevisionInput, "entry" | "entryCarrier" | "authoredSourceMaps">,
  emitted: Pick<EmitRevisionOutput, "linkOwners" | "library">,
): Promise<ReadonlyMap<SlotId, EmittedModule>> {
  const { deltas } = await materializeClientLinkCompositionV1({
    owners: emitted.linkOwners,
    entry: input.entry,
    ...(input.entryCarrier === undefined ? {} : { entryCarrier: input.entryCarrier }),
    ...(input.authoredSourceMaps === true ? { authoredSourceMaps: true } : {}),
    libraryUrl: emitted.library.url,
  });
  return deltas;
}

/** One slot's linked delta module. */
export async function linkedDelta(
  input: Pick<EmitRevisionInput, "entry" | "entryCarrier" | "authoredSourceMaps">,
  emitted: Pick<EmitRevisionOutput, "linkOwners" | "library">,
  slot: SlotId,
): Promise<EmittedModule> {
  const delta = (await linkedDeltas(input, emitted)).get(slot);
  if (delta === undefined) throw new Error(`the link publishes no delta for ${slot}`);
  return delta;
}
