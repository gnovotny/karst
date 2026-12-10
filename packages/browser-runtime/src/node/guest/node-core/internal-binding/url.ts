// `internalBinding('url')`. Only `format` is read (`lib/url.js`, `url.format(URL, options)`;
// browser-node overrides `internal/url`): `BindingData::Format` over the browser's URL.
import { toUnicode } from "./encoding_binding";

export default {
  format(href: string, hash: boolean, unicode: boolean, search: boolean, auth: boolean): string {
    let out: URL;
    try {
      out = new URL(`${href}`);
    } catch {
      return href;
    }
    if (!hash) out.hash = "";
    if (!search) out.search = "";
    if (!auth) {
      out.username = "";
      out.password = "";
    }
    const ascii = out.hostname;
    const hostname = unicode ? toUnicode(ascii) : ascii;
    if (hostname === ascii) return out.href;
    // The URL host setter would encode the Unicode name again, so splice it into the href.
    const userinfo =
      out.username || out.password
        ? `${out.username}${out.password ? `:${out.password}` : ""}@`
        : "";
    const at = out.protocol.length + 2 + userinfo.length;
    return out.href.slice(0, at) + hostname + out.href.slice(at + ascii.length);
  },
};
