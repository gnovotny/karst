// `node:repl` is a name only: no Karst run reaches it.
import { unavailableBuiltin } from "./unavailable-builtin";

export default unavailableBuiltin("repl") as unknown as typeof import("node:repl");
