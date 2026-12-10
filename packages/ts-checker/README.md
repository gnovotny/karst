# @karst/ts-checker

Owns installed TypeScript verdict authority, declaration selection, witness rendering, and
stable typed diagnostics. The installed LSP backend supports the profile-selected checker:
Strada (TypeScript 6.0.3, the browser checker) or tsrs (the `karst` release's
native TypeScript 7 port, the default elsewhere). The Strada server ships as
`strada-lsp-server.js`.

Tests check through the same installed backend (`test/installed-checker-fixture.ts`); the
repository's own typecheck runs the tsrs CLI. In-process TypeScript 6 parsing and printing support declaration selection, witnesses, and
intrinsic-type repairs. Installed checker epochs retain exact compiler/declaration authority,
bounded file transfers, affected diagnostics, and lifecycle ownership ([preparation and admission: type
checking](../../docs/specs/preparation-and-admission.md#type-checking)).

The root exports checker contracts, including the installed checker epoch the project-service
installed-dependency owner uses. Independent query and
invocation-recovery fixtures live under the server-operation `testing` and `query/testing` subpaths.
