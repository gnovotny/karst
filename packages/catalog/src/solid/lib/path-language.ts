// The language a file's extension names. Its own module, with no imports, so the Shiki module Helm
// serves as one asset (`shiki-highlighter.ts`) can carry it to a host that may not bundle catalog
// source (`@karst/chat`).

/** File extensions with a highlighted language, as EmDash Build's `highlightCode.ts` maps them. */
const PATH_LANGUAGES: Readonly<Record<string, string>> = {
  css: "css",
  html: "html",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "tsx",
  json: "json",
  md: "markdown",
};

/** The language `path`'s extension names, or `undefined` when it names none of `PATH_LANGUAGES`. */
export function pathLanguage(path: string | undefined): string | undefined {
  const extension = path?.split(".").pop()?.toLowerCase();
  return extension !== undefined && Object.hasOwn(PATH_LANGUAGES, extension)
    ? PATH_LANGUAGES[extension]
    : undefined;
}
