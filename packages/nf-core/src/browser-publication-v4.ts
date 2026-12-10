/** One fixed browser-shell file in the pinned-Tailwind publication grammar. */
export interface BrowserShellPublicationFileV4 {
  readonly storageKey: string;
  readonly servedPath: string;
  readonly role: "initial-html" | "browser-asset";
}

function publicationFile<const File extends BrowserShellPublicationFileV4>(
  file: File,
): Readonly<File> {
  return Object.freeze(file);
}

/** Semantic names for producers; every other view is derived from these entries. */
export const BROWSER_SHELL_PUBLICATION_FILE_V4 = Object.freeze({
  indexHtml: publicationFile({
    storageKey: "index.html",
    servedPath: "/",
    role: "initial-html",
  }),
  shellJavaScript: publicationFile({
    storageKey: "assets/shell.js",
    servedPath: "/assets/shell.js",
    role: "browser-asset",
  }),
  bootGuard: publicationFile({
    storageKey: "assets/boot-guard.js",
    servedPath: "/assets/boot-guard.js",
    role: "browser-asset",
  }),
  shellCss: publicationFile({
    storageKey: "assets/shell.css",
    servedPath: "/assets/shell.css",
    role: "browser-asset",
  }),
  normalForm: publicationFile({
    storageKey: "assets/nf.json",
    servedPath: "/assets/nf.json",
    role: "browser-asset",
  }),
  routes: publicationFile({
    storageKey: "assets/routes.json",
    servedPath: "/assets/routes.json",
    role: "browser-asset",
  }),
  catalog: publicationFile({
    storageKey: "assets/catalog.json",
    servedPath: "/assets/catalog.json",
    role: "browser-asset",
  }),
});

/** Ordered fixed vocabulary used by publisher validation and serving evidence. */
export const BROWSER_SHELL_PUBLICATION_FILES_V4 = Object.freeze([
  BROWSER_SHELL_PUBLICATION_FILE_V4.indexHtml,
  BROWSER_SHELL_PUBLICATION_FILE_V4.shellJavaScript,
  BROWSER_SHELL_PUBLICATION_FILE_V4.bootGuard,
  BROWSER_SHELL_PUBLICATION_FILE_V4.shellCss,
  BROWSER_SHELL_PUBLICATION_FILE_V4.normalForm,
  BROWSER_SHELL_PUBLICATION_FILE_V4.routes,
  BROWSER_SHELL_PUBLICATION_FILE_V4.catalog,
]);
