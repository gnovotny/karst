import { fileURLToPath } from "node:url";

/**
 * Default resolver for the Pi MCP extension entry file.
 *
 * That file is authored and built from `@karst/cli` (`pi-mcp-extension.ts`);
 * `karst agent` keeps resolving it itself, relative to `agent-command.ts`'s
 * own compiled location, and this module changes nothing about that path.
 *
 * Release assembly flattens every `bundled-internal-entry` output — this
 * package's own children (`project-service-host-child.js`, `pglite-worker.js`)
 * as well as the CLI's Pi entries — into one `dist/` directory
 * (`packages/karst/release-input-census.json`), so a project-service module
 * can resolve them relative to its own `import.meta.url` exactly the way
 * `local-process-lifecycle.ts` resolves `serverHostChildEntryPath`. A caller
 * that needs a different path (tests, the outside-checkout installed runtime)
 * passes its own value instead of calling these.
 */
export function defaultPiExtensionEntryPath(): string {
  return fileURLToPath(new URL("./karst-mcp.js", import.meta.url));
}
