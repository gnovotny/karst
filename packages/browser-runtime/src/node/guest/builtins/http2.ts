// `node:http2` keeps only its constants: no Karst run reaches the rest.
import { HTTP2_CONSTANTS } from "./http2-constants";
import { unavailableBuiltin } from "./unavailable-builtin";

export default unavailableBuiltin("http2", {
  constants: HTTP2_CONSTANTS,
}) as unknown as typeof import("node:http2");
