// @vitest-environment jsdom
/**
 * JSX text differential: the installed Solid compiler must emit the same
 * code for authored source and for its canonical NF print. Template HTML is
 * compared after an HTML parse and reserialization, so `&#32;` and a literal
 * space, or an omitted and an explicit closing tag, compare equal while any
 * difference in rendered text or structure does not. Component and fragment
 * text children are string literals in the emitted code and compare exactly.
 */
import { transformSync, type PluginItem } from "@babel/core";
import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";

import { normalizeProjectModules, printProject } from "@karst/nf-transform";

import { JSX_BACKEND_OPTIONS } from "../src/compile/contracts";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const require = createRequire(import.meta.url);
const jsxPlugin = require("@solidjs/babel-plugin") as PluginItem;

function compile(source: string): string {
  const out = transformSync(source, {
    filename: "app/main.tsx",
    babelrc: false,
    configFile: false,
    presets: [[require.resolve("@babel/preset-typescript"), { isTSX: true, allExtensions: true }]],
    plugins: [[jsxPlugin, { ...JSX_BACKEND_OPTIONS }]],
  });
  if (typeof out?.code !== "string") throw new Error("Solid JSX backend produced no module");
  return out.code;
}

/** Emitted code with every `_$template(`…`)` HTML reparsed and reserialized. */
function canonicalEmit(code: string): string {
  return code.replace(
    /(_\$template\()`((?:[^`\\]|\\.)*)`/g,
    (_match, call: string, raw: string) => {
      const html = new Function(`return \`${raw}\`;`)() as string;
      const template = document.createElement("template");
      template.innerHTML = html;
      return `${call}${JSON.stringify(template.innerHTML)}`;
    },
  );
}

async function printed(source: string): Promise<string> {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  return printProject(project)[0]!.text;
}

const BOX =
  "function Box(props: { children?: unknown }) {\n  return <section>{props.children as never}</section>;\n}\n";

const component = (jsx: string, prefix = ""): string =>
  `${prefix}export function App() {\n  function n() {\n    return 1;\n  }\n  return ${jsx};\n}\n`;

const ENTITY_NAMES =
  `quot amp apos lt gt nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml OElig oelig Scaron scaron Yuml fnof circ tilde Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho Sigma Tau Upsilon Phi Chi Psi Omega alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega thetasym upsih piv ensp emsp thinsp zwnj zwj lrm rlm ndash mdash lsquo rsquo sbquo ldquo rdquo bdquo dagger Dagger bull hellip permil prime Prime lsaquo rsaquo oline frasl euro image weierp real trade alefsym larr uarr rarr darr harr crarr lArr uArr rArr dArr hArr forall part exist empty nabla isin ni prod sum minus lowast radic prop infin ang and or cap cup int there4 sim cong asymp ne equiv le ge sub sup nsub sube supe oplus otimes perp sdot lceil rceil lfloor rfloor loz spades clubs hearts diams`.split(
    " ",
  );
const ENTITY_TEXT = ENTITY_NAMES.map((name) => `&${name};`).join(" ");

const CASES: readonly (readonly [string, string])[] = [
  ["space between inline elements", component("<p><b>a</b> <i>b</i></p>")],
  ["spaces beside a lone expression", component("<p>{n()}  </p>")],
  ["literal NBSP inside text", component("<p>a\u00a0\u00a0b</p>")],
  ["empty container between texts under an intrinsic element", component("<p>a{}b {} c</p>")],
  ["lone CR between elements", component("<p><b>a</b>\r  <i>b</i></p>")],
  ["line-feed whitespace between elements", component("<p><b>a</b>\n    <i>b</i>  \n  </p>")],
  ["interior runs and kept trailing space", component("<p>a   b\t<b>x</b>a \n\n    b  \n  </p>")],
  ["first-line leading whitespace", component("<p>  hello\n     world  <b>x</b></p>")],
  ["text around expressions", component("<p>count: {n()} items <b>x</b> {n()}</p>")],
  ["string expression space", component('<p>{" "}<b>x</b>{" "}</p>')],
  ["references", component("<p>a&nbsp;&nbsp;b &amp; AT&T &#x41;&#65; &lt;&gt;&#123;&#125;</p>")],
  ["referenced whitespace", component("<p>&#32;lead&#9;tab&#10;lf&#13;cr trail&#32;</p>")],
  ["all unambiguous named references", component(`<p>${ENTITY_TEXT}</p>`)],
  ["fragment children", component("<><b>a</b> <i>b</i>  x   y \n  </>")],
  ["component children", component("<Box> <b>a</b> x  y &nbsp; </Box>", BOX)],
  ["component references", component(`<Box>${ENTITY_TEXT}</Box>`, BOX)],
  // Edge spaces print literally on the neighbouring child's or tag's line (`jsxTextGlue`).
  [
    "edge spaces beside an inline element",
    component('<h1 class="t">A little joy, <span class="r">one recipe</span> at a time.</h1>'),
  ],
  ["edge spaces beside expressions", component("<p>{n()} items of {n()} </p>")],
  ["space-only text between expressions", component("<p>{n()} {n()}</p>")],
  ["edge spaces at the container's tags", component("<p> lead<b>x</b>trail </p>")],
  ["component edge spaces", component("<Box> a <b>x</b> b </Box>", BOX)],
  ["doubled edge spaces", component("<p>a&#32; <b>x</b> &#32;b</p>")],
  ["fragment edge spaces", component("<> a <b>x</b> {n()} </>")],
];

describe("JSX text: installed Solid compiler on authored source vs canonical NF print", () => {
  test.each(CASES)("%s", async (_name, source) => {
    const canonical = await printed(source);
    expect(canonicalEmit(compile(canonical))).toBe(canonicalEmit(compile(source)));
  });
});

// Inputs whose canonical print would compile differently refuse instead
// (`@karst/nf-transform` attribute-grammar tests pin each reason). Each row shows the
// difference the refusal prevents.
const REFUSED: readonly (readonly [string, string, string])[] = [
  // `checkLength` does not count the tab, so no hydration markers; `&#32;` counts.
  ["tab beside a lone expression", component("<p>{n()}\t</p>"), component("<p>{n()}&#32;</p>")],
  // The compiler passes two children; one merged text is a single string.
  [
    "empty container between component texts",
    component("<Box>a{}b</Box>", BOX),
    component("<Box>ab</Box>", BOX),
  ],
  ["empty container between fragment texts", component("<>a{}b</>"), component("<>ab</>")],
];

describe("JSX text: refused inputs compile differently from the nearest canonical form", () => {
  test.each(REFUSED)("%s", async (_name, source, nearest) => {
    await expect(printed(source)).rejects.toMatchObject({ code: "KST_JSX_TEXT_NOT_PRINTABLE" });
    expect(canonicalEmit(compile(nearest))).not.toBe(canonicalEmit(compile(source)));
  });
});
