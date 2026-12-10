// Storybook's Vite builder loads this file as the base config, before the framework preset's
// `viteFinal` (`.storybook/main.ts` holds the rest). The preset adds the Solid 1
// `vite-plugin-solid` unless a plugin named `solid` is already present; this is that plugin.
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  // The fork exports no `solid-js/refresh` HMR runtime, so an edit reloads the story.
  plugins: [solid({ refresh: false, performanceTracks: false })],
});
