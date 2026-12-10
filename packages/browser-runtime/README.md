# Browser runtime

`@karst/browser-runtime` hosts Karst's Node process tree inside a browser on the browser runtime:
Web Workers running browser-node, the vendored Node builtins under `src/node/` (an AGPL fork of node-worker; see its `PROVENANCE.md`).
`@karst/client-runtime` runs the authored UI. The package owns
image assembly, platform adapters, supervision and the local origin server; `harness/` holds
development launchers, regression tests, measurements and upstream reproducers.

From the repository root, with workspace dependencies and Google Chrome installed:

```sh
pnpm spawn:box
```

The launcher prepares the verified image, opens visible Chrome and starts `karst start` inside
the sandbox. The first run can take several minutes. Close Chrome or press Ctrl-C to stop.
Each launch uses a fresh regular browser profile. The launcher starts a loopback WISP relay for
the guest runtime's relay-only hosts; provider credentials are not configured by the launcher.
It builds the browser image from the current checkout.

Karst in the browser is the public browser experience built on this sandbox. Its local lifecycle
and persistence checks live alongside the runtime regressions; hosted launch remains subject to
staging and launch gates.

Package commands:

```sh
pnpm --filter @karst/browser-runtime image
pnpm --filter @karst/browser-runtime test
pnpm --filter @karst/browser-runtime typecheck
```

The package test command runs its default lane. Every test that opens the browser harness uses the
repository browser lane. See
`docs/guides/testing.md` for those commands. The browser tests write no measurement files.
