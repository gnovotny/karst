// The Storybook workbench for catalog, chat and Helm components and the browser runtime's launcher
// view. Stories sit beside their components (ruling R4), in each package's `src` (the launcher's in
// `web/page-view`).
import { createRequire } from "node:module";

import tailwind from "@tailwindcss/vite";
import { mergeConfig } from "vite";

import { solidForkDefines, solidForkTestAliases } from "../../../vitest.shared.ts";

const localRequire = createRequire(import.meta.url);

const storyGlobs = [
  ...["catalog", "chat", "helm"].map((pkg) => `../../../packages/${pkg}/src/**/*.stories.tsx`),
  "../../../packages/browser-runtime/web/page-view/*.stories.tsx",
];

/**
 * What the workbench adds to the Vite config the framework preset builds. The Solid plugin is not
 * among it: it sits in `../vite.config.ts`, since it has to be in the base config before the
 * preset runs, or the preset adds the Solid 1 `vite-plugin-solid`.
 */
function workbenchAdditions() {
  return {
    plugins: [tailwind()],
    // The fork's source reads its dev, observe and test flags; the workbench is a dev build.
    define: solidForkDefines,
    resolve: {
      // A single Solid: `solid-js` and `@solidjs/signals` come from the fork's source.
      dedupe: ["solid-js", "@solidjs/web"],
      alias: [
        ...solidForkTestAliases,
        // The catalog's `theme.css` imports it, but the catalog directory does not install it.
        { find: /^tw-animate-css$/u, replacement: localRequire.resolve("tw-animate-css") },
      ],
    },
  };
}

/** Opened as a page, the story frame has no icon, so Chrome asks for /favicon.ico and logs a 404. */
const FRAME_ICON = '<link rel="icon" href="favicon.svg" type="image/svg+xml">';

/**
 * Docgen is off: it appends a `__docgenInfo` assignment for every name a re-export barrel passes
 * on, even one the barrel never binds (the catalog's vendored formisch index), and that assignment
 * throws a ReferenceError as soon as a story imports the catalog.
 */
const frameworkOptions = { docgen: false } as const;

export default {
  stories: storyGlobs,
  framework: { name: "storybook-solidjs-vite", options: frameworkOptions },
  viteFinal: (base) => mergeConfig(base, workbenchAdditions()),
  previewHead: (head) => [head, FRAME_ICON].join("\n"),
  addons: ["@storybook/addon-a11y"],
  // No telemetry, crash reports or release notes, and no "Get started" checklist in the sidebar.
  core: { disableTelemetry: true, disableWhatsNewNotifications: true },
  features: { sidebarOnboardingChecklist: false },
} satisfies import("storybook-solidjs-vite").StorybookConfig;
