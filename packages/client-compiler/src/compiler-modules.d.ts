declare module "@babel/preset-typescript" {
  import type { PluginItem } from "@babel/core";

  const preset: PluginItem | Readonly<{ default: PluginItem }>;
  export default preset;
}

declare module "@solidjs/babel-plugin" {
  import type { PluginItem } from "@babel/core";

  const plugin: PluginItem | Readonly<{ default: PluginItem }>;
  export default plugin;
}
