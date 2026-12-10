import { transformSync } from "@babel/core";

/**
 * Loads Babel's parser, traverser and generator by running one empty transform. The bundled CommonJS
 * modules load at their first use, and the first edit otherwise pays for them.
 */
export function warmBabelV1(): void {
  transformSync("", { babelrc: false, configFile: false });
}
