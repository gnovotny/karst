import type { EmitRevisionInput, EmitRevisionOutput } from "./contracts";
import { emitRevision as emitRevisionCore } from "./emit-revision";

const refuseUncomposedEcosystem = async (): Promise<never> => {
  throw new TypeError("installed ecosystem authority is not composed");
};

/** Client-compiler composition without an ecosystem bundler. */
export function emitRevision(input: EmitRevisionInput): Promise<EmitRevisionOutput> {
  return emitRevisionCore(input, refuseUncomposedEcosystem);
}
