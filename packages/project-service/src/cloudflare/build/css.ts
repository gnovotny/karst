/**
 * Vite's CSS `url()` pass for the stylesheets the tab build bundles beside the accepted stylesheet
 * (a package's, or the export's font sheet): each relative URL names a file the build emits as an
 * asset. The URL scanner is `@tailwindcss/node`'s `urls.ts` from Tailwind CSS 4.3.2 (MIT License,
 * Copyright (c) Tailwind Labs, Inc.), itself inlined from Vite.
 */
// `@tailwindcss/node`'s `urls.ts`, itself inlined from Vite (MIT, Copyright (c) 2019-present,
// VoidZero Inc. and Vite contributors), on the stylesheet's text rather than its declarations.
const cssUrlRE =
  /(?<!@import\s+)(?<=^|[^\w\-\u0080-\uffff])url\((\s*('[^']+'|"[^"]+")\s*|[^'")]+)\)/u;
const cssImageSetRE = /(?<=image-set\()((?:[\w-]{1,256}\([^)]*\)|[^)])*)(?=\))/u;
const cssNotProcessedRE = /(?:gradient|element|cross-fade|image)\(/u;
const dataUrlRE = /^\s*data:/iu;
const externalRE = /^([a-z]+:)?\/\//u;
const functionCallRE = /^[A-Z_][.\w-]*\(/iu;
const imageCandidateRE =
  /(?:^|\s)(?<url>[\w-]+\([^)]*\)|"[^"]*"|'[^']*'|[^,]\S*[^,])\s*(?:\s(?<descriptor>\w[^,]+))?(?:,|$)/gu;
const nonEscapedDoubleQuoteRE = /(?<!\\)"/gu;
const escapedSpaceCharactersRE = /(?: |\\t|\\n|\\f|\\r)+/gu;

function joinPosix(base: string, url: string): string {
  const parts: string[] = [];
  for (const segment of `${base}/${url}`.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return `/${parts.join("/")}`;
}

/** The path a relative stylesheet URL names from the stylesheet's directory. */
export function cssUrlPath(directory: string, url: string): string {
  return joinPosix(directory, url.replace(/[?#].*$/u, ""));
}

/**
 * `css` with each `url()` and `image-set()` URL that is not external, data, or a function call
 * through `replacer` (Vite's and Tailwind's URL pass).
 */
export function replaceCssUrls(css: string, replacer: (url: string) => string): string {
  if (!css.includes("url(") && !css.includes("image-set(")) return css;
  const doUrlReplace = (rawUrl: string, matched: string): string => {
    let wrap = "";
    const first = rawUrl[0];
    if (first === '"' || first === "'") {
      wrap = first;
      rawUrl = rawUrl.slice(1, -1);
    }
    if (
      externalRE.test(rawUrl) ||
      dataUrlRE.test(rawUrl) ||
      !/[.a-zA-Z0-9_]/u.test(rawUrl[0] ?? "") ||
      functionCallRE.test(rawUrl)
    )
      return matched;
    let newUrl = replacer(rawUrl);
    if (wrap === "" && newUrl !== encodeURI(newUrl)) wrap = '"';
    if (wrap === "'" && newUrl.includes("'")) wrap = '"';
    if (wrap === '"' && newUrl.includes('"'))
      newUrl = newUrl.replace(nonEscapedDoubleQuoteRE, '\\"');
    return `url(${wrap}${newUrl}${wrap})`;
  };
  const replaceAll = (input: string, re: RegExp, replace: (match: RegExpExecArray) => string) => {
    let remaining = input;
    let rewritten = "";
    let match: RegExpExecArray | null;
    while ((match = re.exec(remaining))) {
      rewritten += remaining.slice(0, match.index) + replace(match);
      remaining = remaining.slice(match.index + match[0].length);
    }
    return rewritten + remaining;
  };
  const rewriteCssUrls = (text: string) =>
    replaceAll(text, cssUrlRE, ([matched, rawUrl]) => doUrlReplace(rawUrl!.trim(), matched));
  return css
    .split(/(?<=[;{}])/u)
    .map((declaration) => {
      if (cssImageSetRE.test(declaration))
        return replaceAll(declaration, cssImageSetRE, ([, rawUrl]) =>
          [
            ...rawUrl!
              .trim()
              .replace(escapedSpaceCharactersRE, " ")
              .replace(/\r?\n/u, "")
              .replace(/,\s+/u, ", ")
              .replaceAll(/\s+/gu, " ")
              .matchAll(imageCandidateRE),
          ]
            .map(({ groups }) => ({
              url: groups?.url?.trim() ?? "",
              descriptor: groups?.descriptor?.trim() ?? "",
            }))
            .filter(({ url }) => url !== "")
            .map(({ url, descriptor }) => {
              const rewritten = cssUrlRE.test(url)
                ? rewriteCssUrls(url)
                : cssNotProcessedRE.test(url)
                  ? url
                  : doUrlReplace(url, url);
              return rewritten + (descriptor ? ` ${descriptor}` : "");
            })
            .join(", "),
        );
      return cssUrlRE.test(declaration) ? rewriteCssUrls(declaration) : declaration;
    })
    .join("");
}
