// Deliberately missing: import { labelOf } from "./helpers";
// Lenient autofix should resolve the unambiguous export and rewrite at print.
function show(title: string) {
  return labelOf(title);
}
