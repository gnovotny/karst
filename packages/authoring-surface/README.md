# @karst/authoring-surface

What the product agent is told and what it can call: the prompt compiler, tool declarations and
contracts, the diagnostics registry and guidance. It defines the `patch`, `source-edit` and `bash`
protocols (`agent-protocol-*-definition.ts`); a composition of any of them serves the one
source-target tool surface.

The project service registers the protocols and owns the MCP transport and host composition. This
package has no standalone server or executable. `mcp-server-for-surface.ts` and
`stdio-transport.ts` are its only MCP SDK modules.

## Spec

[Authoring surface](../../docs/specs/authoring-surface.md) governs this package; the
[routing table](../../docs/specs/README.md#routing) names its sections and conformance tests.
