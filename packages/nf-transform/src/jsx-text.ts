/**
 * JSX text and attribute string cooking. `decodeJsxEntities` is a pinned
 * replica of TypeScript 6.0's JSX attribute entity decoder; the entity map is
 * not a public compiler export. JSX text children follow the installed Solid
 * compiler instead ({@link cookJsxText}), so an NF `JsxText` atom is the text
 * Solid renders.
 */
const JSX_ENTITIES: Readonly<Record<string, number>> = {
  quot: 34,
  amp: 38,
  apos: 39,
  lt: 60,
  gt: 62,
  nbsp: 160,
  iexcl: 161,
  cent: 162,
  pound: 163,
  curren: 164,
  yen: 165,
  brvbar: 166,
  sect: 167,
  uml: 168,
  copy: 169,
  ordf: 170,
  laquo: 171,
  not: 172,
  shy: 173,
  reg: 174,
  macr: 175,
  deg: 176,
  plusmn: 177,
  sup2: 178,
  sup3: 179,
  acute: 180,
  micro: 181,
  para: 182,
  middot: 183,
  cedil: 184,
  sup1: 185,
  ordm: 186,
  raquo: 187,
  frac14: 188,
  frac12: 189,
  frac34: 190,
  iquest: 191,
  Agrave: 192,
  Aacute: 193,
  Acirc: 194,
  Atilde: 195,
  Auml: 196,
  Aring: 197,
  AElig: 198,
  Ccedil: 199,
  Egrave: 200,
  Eacute: 201,
  Ecirc: 202,
  Euml: 203,
  Igrave: 204,
  Iacute: 205,
  Icirc: 206,
  Iuml: 207,
  ETH: 208,
  Ntilde: 209,
  Ograve: 210,
  Oacute: 211,
  Ocirc: 212,
  Otilde: 213,
  Ouml: 214,
  times: 215,
  Oslash: 216,
  Ugrave: 217,
  Uacute: 218,
  Ucirc: 219,
  Uuml: 220,
  Yacute: 221,
  THORN: 222,
  szlig: 223,
  agrave: 224,
  aacute: 225,
  acirc: 226,
  atilde: 227,
  auml: 228,
  aring: 229,
  aelig: 230,
  ccedil: 231,
  egrave: 232,
  eacute: 233,
  ecirc: 234,
  euml: 235,
  igrave: 236,
  iacute: 237,
  icirc: 238,
  iuml: 239,
  eth: 240,
  ntilde: 241,
  ograve: 242,
  oacute: 243,
  ocirc: 244,
  otilde: 245,
  ouml: 246,
  divide: 247,
  oslash: 248,
  ugrave: 249,
  uacute: 250,
  ucirc: 251,
  uuml: 252,
  yacute: 253,
  thorn: 254,
  yuml: 255,
  OElig: 338,
  oelig: 339,
  Scaron: 352,
  scaron: 353,
  Yuml: 376,
  fnof: 402,
  circ: 710,
  tilde: 732,
  Alpha: 913,
  Beta: 914,
  Gamma: 915,
  Delta: 916,
  Epsilon: 917,
  Zeta: 918,
  Eta: 919,
  Theta: 920,
  Iota: 921,
  Kappa: 922,
  Lambda: 923,
  Mu: 924,
  Nu: 925,
  Xi: 926,
  Omicron: 927,
  Pi: 928,
  Rho: 929,
  Sigma: 931,
  Tau: 932,
  Upsilon: 933,
  Phi: 934,
  Chi: 935,
  Psi: 936,
  Omega: 937,
  alpha: 945,
  beta: 946,
  gamma: 947,
  delta: 948,
  epsilon: 949,
  zeta: 950,
  eta: 951,
  theta: 952,
  iota: 953,
  kappa: 954,
  lambda: 955,
  mu: 956,
  nu: 957,
  xi: 958,
  omicron: 959,
  pi: 960,
  rho: 961,
  sigmaf: 962,
  sigma: 963,
  tau: 964,
  upsilon: 965,
  phi: 966,
  chi: 967,
  psi: 968,
  omega: 969,
  thetasym: 977,
  upsih: 978,
  piv: 982,
  ensp: 8194,
  emsp: 8195,
  thinsp: 8201,
  zwnj: 8204,
  zwj: 8205,
  lrm: 8206,
  rlm: 8207,
  ndash: 8211,
  mdash: 8212,
  lsquo: 8216,
  rsquo: 8217,
  sbquo: 8218,
  ldquo: 8220,
  rdquo: 8221,
  bdquo: 8222,
  dagger: 8224,
  Dagger: 8225,
  bull: 8226,
  hellip: 8230,
  permil: 8240,
  prime: 8242,
  Prime: 8243,
  lsaquo: 8249,
  rsaquo: 8250,
  oline: 8254,
  frasl: 8260,
  euro: 8364,
  image: 8465,
  weierp: 8472,
  real: 8476,
  trade: 8482,
  alefsym: 8501,
  larr: 8592,
  uarr: 8593,
  rarr: 8594,
  darr: 8595,
  harr: 8596,
  crarr: 8629,
  lArr: 8656,
  uArr: 8657,
  rArr: 8658,
  dArr: 8659,
  hArr: 8660,
  forall: 8704,
  part: 8706,
  exist: 8707,
  empty: 8709,
  nabla: 8711,
  isin: 8712,
  notin: 8713,
  ni: 8715,
  prod: 8719,
  sum: 8721,
  minus: 8722,
  lowast: 8727,
  radic: 8730,
  prop: 8733,
  infin: 8734,
  ang: 8736,
  and: 8743,
  or: 8744,
  cap: 8745,
  cup: 8746,
  int: 8747,
  there4: 8756,
  sim: 8764,
  cong: 8773,
  asymp: 8776,
  ne: 8800,
  equiv: 8801,
  le: 8804,
  ge: 8805,
  sub: 8834,
  sup: 8835,
  nsub: 8836,
  sube: 8838,
  supe: 8839,
  oplus: 8853,
  otimes: 8855,
  perp: 8869,
  sdot: 8901,
  lceil: 8968,
  rceil: 8969,
  lfloor: 8970,
  rfloor: 8971,
  lang: 9001,
  rang: 9002,
  loz: 9674,
  spades: 9824,
  clubs: 9827,
  hearts: 9829,
  diams: 9830,
};

const ENTITY_PATTERN = /&((#((\d+)|x([\da-fA-F]+)))|(\w+));/g;

export function decodeJsxEntities(text: string): string {
  return text.replace(ENTITY_PATTERN, (match, _all, _number, _digits, decimal, hex, word) => {
    const point = decimal
      ? Number.parseInt(decimal, 10)
      : hex
        ? Number.parseInt(hex, 16)
        : JSX_ENTITIES[word];
    return point === undefined ? match : String.fromCodePoint(point);
  });
}

/**
 * Names the HTML parser also decodes without a trailing `;` (the HTML 3.2
 * Latin-1 set plus the upper-case aliases): `&copyright` renders `©right`.
 */
const LEGACY_ENTITY_NAMES: readonly string[] = [
  ...Object.entries(JSX_ENTITIES)
    .filter(
      ([name, point]) =>
        (point >= 160 && point <= 255) ||
        name === "quot" ||
        name === "amp" ||
        name === "lt" ||
        name === "gt",
    )
    .map(([name]) => name),
  "AMP",
  "COPY",
  "GT",
  "LT",
  "QUOT",
  "REG",
];

/**
 * Table names whose rendered meaning differs between the two decoders Solid
 * uses: HTML5 maps `lang`/`rang` to U+27E8/U+27E9, and `html-entities` reads
 * `&notin;` as `&not` followed by `in;`.
 */
const AMBIGUOUS_ENTITY_NAMES: ReadonlySet<string> = new Set(["lang", "rang", "notin"]);

/**
 * Replica of `trimWhitespace` in the installed `@solidjs/babel-plugin`
 * (2.0.0-rc.9 `index.js`): drop CR; when the text has a line feed, strip the
 * leading whitespace of every line after the first, drop whitespace-only
 * lines and join the rest with one space; finally collapse every JavaScript
 * `\s` run to one space. A whitespace-only child without a line feed becomes
 * `" "`; one with a line feed becomes empty and renders nothing.
 */
export function trimJsxTextWhitespace(raw: string): string {
  let text = raw.replace(/\r/g, "");
  if (text.includes("\n")) {
    text = text
      .split("\n")
      .map((line, index) => (index === 0 ? line : line.replace(/^\s*/, "")))
      .filter((line) => !/^\s*$/.test(line))
      .join(" ");
  }
  return text.replace(/\s+/g, " ");
}

/** Code points that both decoders map to themselves for a numeric reference. */
function isPlainNumericReference(point: number): boolean {
  return (
    (point >= 0x01 && point <= 0x7f) ||
    (point >= 0xa0 && point <= 0xd7ff) ||
    (point >= 0xe000 && point < 0x10ffff)
  );
}

/** Why a raw JSX text child has no NF form the installed compiler renders identically. */
type JsxTextRefusalReason =
  /** A character reference the compiler's two decoders do not agree on. */
  | "ambiguous-reference"
  /** Whitespace-only text of tabs or other non-space whitespace on one line. */
  | "non-space-whitespace";

export type CookedJsxText =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: JsxTextRefusalReason; readonly reference?: string };

/**
 * The text Solid renders for one raw JSX text child. The compiler first drops
 * a child matching `/^[\r\n]\s*$/` (`filterChildren`), then applies
 * {@link trimJsxTextWhitespace}, then decodes character references.
 *
 * Whitespace-only text on one line must be spaces: the compiler's
 * `checkLength` counts it toward hydration markers only when it matches
 * `/^ *$/`, while its canonical print (spaces) always counts, so `{n()}\t`
 * and `{n()} ` compile differently.
 *
 * Solid decodes references with the browser HTML parser for intrinsic-element
 * templates and with `html-entities` for component and fragment children. A
 * reference decodes here only where both agree: `&#N;`/`&#xH;` outside NUL, C1
 * controls, surrogates and U+10FFFF, or a `;`-terminated table name. `&`
 * followed by neither `#` nor a letter/digit run, or by a run without `;` that
 * no legacy name prefixes, is literal. Anything else refuses (`ok: false`)
 * instead of guessing a rendering. An empty `text` renders nothing.
 */
export function cookJsxText(raw: string): CookedJsxText {
  if (/^[\r\n]\s*$/.test(raw)) return { ok: true, text: "" };
  if (/^\s*$/.test(raw) && !raw.includes("\n") && !/^ +$/.test(raw)) {
    return { ok: false, reason: "non-space-whitespace" };
  }
  const text = trimJsxTextWhitespace(raw);
  let out = "";
  let index = 0;
  while (index < text.length) {
    const amp = text.indexOf("&", index);
    if (amp < 0) {
      out += text.slice(index);
      break;
    }
    out += text.slice(index, amp);
    const rest = text.slice(amp);
    if (rest.startsWith("&#")) {
      const numeric = /^&#(?:(\d+)|[xX]([\da-fA-F]+));/.exec(rest);
      const point =
        numeric === null
          ? undefined
          : numeric[1] !== undefined
            ? Number.parseInt(numeric[1], 10)
            : Number.parseInt(numeric[2]!, 16);
      if (numeric === null || point === undefined || !isPlainNumericReference(point)) {
        return {
          ok: false,
          reason: "ambiguous-reference",
          reference: /^&#[\da-zA-Z]*;?/.exec(rest)![0],
        };
      }
      out += String.fromCodePoint(point);
      index = amp + numeric[0].length;
      continue;
    }
    const named = /^&([\da-zA-Z]+)(;?)/.exec(rest);
    if (named === null) {
      out += "&";
      index = amp + 1;
      continue;
    }
    const name = named[1]!;
    if (named[2] === ";") {
      const point = Object.hasOwn(JSX_ENTITIES, name) ? JSX_ENTITIES[name] : undefined;
      if (point === undefined || AMBIGUOUS_ENTITY_NAMES.has(name)) {
        return { ok: false, reason: "ambiguous-reference", reference: named[0] };
      }
      out += String.fromCodePoint(point);
      index = amp + named[0].length;
      continue;
    }
    if (LEGACY_ENTITY_NAMES.some((legacy) => name.startsWith(legacy))) {
      return { ok: false, reason: "ambiguous-reference", reference: named[0] };
    }
    out += "&";
    index = amp + 1;
  }
  return { ok: true, text: out };
}

/**
 * Raw JSX text for a cooked atom as the canonical printer lays it out
 * ({@link jsxTextGlue}): such that {@link cookJsxText} of the printed child
 * list returns the atom. JSX syntax characters become references and every
 * JavaScript `\s` code point except U+0020 becomes a numeric reference. A
 * U+0020 stays literal unless it follows another literal space: the printer
 * keeps an atom's edge space on the line of the neighbouring child or tag, where
 * Solid's trimming leaves it, and only run collapsing would merge two spaces.
 */
export function escapeJsxText(cooked: string): string {
  // oxlint-disable-next-line typescript/no-misused-spread -- escapes per code point; a surrogate pair stays whole
  const chars = [...cooked];
  let out = "";
  let previousLiteralSpace = false;
  chars.forEach((char) => {
    let piece: string;
    switch (char) {
      case "&":
        piece = "&amp;";
        break;
      case "<":
        piece = "&lt;";
        break;
      case ">":
        piece = "&gt;";
        break;
      case "{":
        piece = "&#123;";
        break;
      case "}":
        piece = "&#125;";
        break;
      case " ":
        piece = previousLiteralSpace ? "&#32;" : " ";
        break;
      default:
        piece = /\s/.test(char) ? `&#${char.codePointAt(0)!};` : char;
    }
    previousLiteralSpace = piece === " ";
    out += piece;
  });
  return out;
}

/**
 * Where the canonical printer keeps a JSX text atom on its neighbours' line.
 * Solid strips the leading whitespace of every text line after the first, and
 * drops whitespace-only lines, so an edge space survives only beside non-layout
 * text on its own line: an atom that starts with a space (`start`) continues
 * the line of the previous child or opening tag, and the child or closing tag
 * after an atom that ends with a space (`end`) continues the atom's line.
 * `<h1>A little joy, <span>one recipe</span> at a time.</h1>` prints its two
 * spaces literally this way instead of as `&#32;` on separate lines.
 */
export function jsxTextGlue(cooked: string): { readonly start: boolean; readonly end: boolean } {
  return { start: cooked.startsWith(" "), end: cooked.endsWith(" ") };
}
