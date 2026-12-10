// The workbench's toolbar scheme switch and the frames around a story: a catalog story gets the
// catalog's dark marker on <html>, a Helm story sits in Helm's aside with Helm's theme forced, and a
// launcher story gets `data-kb-theme` on <html>, as the launcher page sets it.
import { untrack } from "solid-js";
import { createDecorator, createJSXDecorator, type Preview } from "storybook-solidjs-vite";

// DM Sans, which a Karst project page gets from the shell stylesheet (packages/browser-shell/build.mjs).
import "@fontsource-variable/dm-sans/wght.css";
import "../../../packages/helm/src/ui-style.gen.css";
import "./preview.css";

const SCHEMES = ["light", "dark"] as const;
type Scheme = (typeof SCHEMES)[number];

/** The toolbar's scheme; light unless dark is chosen. */
const scheme = (globals: Readonly<Record<string, unknown>>): Scheme =>
  globals.scheme === "dark" ? "dark" : "light";

const isHelm = (context: { readonly title: string }): boolean => context.title.startsWith("Helm/");
const isLauncher = (context: { readonly title: string }): boolean =>
  context.title.startsWith("Launcher/");

const preview: Preview = {
  globalTypes: {
    scheme: {
      description: "Color scheme",
      toolbar: { icon: "contrast", items: [...SCHEMES], dynamicTitle: true },
    },
  },
  initialGlobals: { scheme: "light" },
  decorators: [
    // `context.globals` is a Solid store and a decorator runs inside the story's memo: a tracked
    // read in a decorator body re-runs the memo on a scheme change, which then renders nothing.
    // Storybook calls a plain decorator again on each globals change instead, so this one reads
    // untracked. A catalog story takes the catalog's dark marker on <html>, as an application does.
    createDecorator((Story, context) => {
      const mode = untrack(() => scheme(context.globals));
      const root = document.documentElement;
      const launcher = isLauncher(context);
      root.classList.toggle("dark", !isHelm(context) && !launcher && mode === "dark");
      if (launcher && mode === "dark") root.setAttribute("data-kb-theme", "dark");
      else root.removeAttribute("data-kb-theme");
      return Story();
    }),
    // A Helm story sits in Helm's aside with Helm's own theme forced, as `writeHelmLook`
    // writes it: a forced dark also carries `data-kb-theme`. The attributes track the store; a JSX
    // decorator renders once per story.
    createJSXDecorator((Story, context) =>
      isHelm(context) ? (
        <aside
          data-helm-shell=""
          data-helm-theme={scheme(context.globals)}
          data-kb-theme={scheme(context.globals) === "dark" ? "dark" : undefined}
        >
          <Story />
        </aside>
      ) : (
        <Story />
      ),
    ),
  ],
};

export default preview;
