import type { Plugin } from "esbuild";

export const SOLID_BUILD_TOKENS: readonly string[];
export function replaceSolidBuildTokens(source: string, dev: boolean): string;
export function solidBuildTokensPlugin(dev: boolean): Plugin;
