// `internalBinding('url_pattern')`: Node's `src/node_url_pattern.cc` exports one class,
// `URLPattern` (`exec`, `test`), which `lib/url.js` serves. The browser's WHATWG `URLPattern` is
// that class; a browser without one refuses its construction.
import { layerRefusal } from "../../layer-refusal";

const URLPattern =
  (globalThis as { URLPattern?: unknown }).URLPattern ??
  function URLPattern(): never {
    throw layerRefusal("member-unavailable", "url.URLPattern");
  };

export default { URLPattern };
