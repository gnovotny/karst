// `internalBinding('encoding_binding')` — IDNA. `toASCII` lowercases an ASCII name and sends any
// other through the browser's URL host parser, which applies UTS #46; `toUnicode` decodes `xn--`
// labels with Node's own `punycode`.
// @ts-ignore - CJS upstream module, no types
import punycode from "node-core:punycode";

/** `ada::idna::to_ascii`, as far as the host URL parser reproduces it. */
export function toASCII(domain: unknown): string {
  const input = String(domain);
  if (input === "") return input;
  // ada's `to_ascii` maps an ASCII name by lowercasing it; the URL parser would also rewrite an
  // IPv4 number (`2130706433` → `127.0.0.1`), which `to_ascii` does not.
  if (!/[\u0080-\uffff]/.test(input)) return input.toLowerCase();
  try {
    return new URL(`http://${input}`).hostname;
  } catch {
    // A name UTS #46 refuses: ada answers "", and `url.parse` then throws ERR_INVALID_URL.
    return "";
  }
}

export function toUnicode(domain: unknown): string {
  const input = String(domain);
  const labels = input.split(".");
  let changed = false;
  for (let i = 0; i < labels.length; i++) {
    if (labels[i]!.startsWith("xn--")) {
      try {
        // Node keeps a label punycode decodes to nothing (`xn--`, `xn--a`).
        const decoded = punycode.toUnicode(labels[i]);
        if (decoded !== "") {
          labels[i] = decoded;
          changed = true;
        }
      } catch {
        /* leave the label alone when it is not valid punycode */
      }
    }
  }
  return changed ? labels.join(".") : input;
}

export default { toASCII, toUnicode };
