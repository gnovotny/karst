/** A module's top-level declarations, in the forms Karst admits: exported, unexported, unbound. */
import { collection } from "../../src/collection-authoring";

const declare = collection as unknown as (
  name: string,
  fields: Readonly<Record<string, unknown>>,
) => unknown;

export const Exported = declare("exported", { label: { type: "text" } });
// oxlint-disable-next-line no-unused-vars -- an unreferenced declaration must still evaluate
const Unexported = declare("unexported", { label: { type: "text" } });
declare("unbound", { label: { type: "text" } });
