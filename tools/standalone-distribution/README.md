# Standalone distribution proof harness

This repository-only harness packs one already assembled `karst` staging directory, probes its
selected native closure, publishes the same archive once to a temporary loopback Verdaccio, removes
the required temporary dist-tag, and proves exact-version acquisition before and after a registry
restart. It then runs the registry-acquired `karst create` through the selected manager lanes,
checking the project lock, strict lifecycle policy, installed package and local executable. Karst admits Node
>=24.15.0 <25 || 26.x, npm 11.x or 12.x, and pnpm 11.x or 12.x. Generated projects record those ranges and retain
the full creation version only as provenance. The harness uses the repository's installed
`npm@12.x` and `pnpm@12.x` binaries as proof samples; child creates inherit those
repository tool directories first on `PATH`. Each lane first proves that the approved fixture
script runs. For an unapproved bootstrap script, npm's strict policy refuses before the bin, while
pnpm's `dlx` may continue to the bin; in that path the dependency-script marker must stay absent and
the bin must record its normal success or failure. Initial-install and frozen-reinstall denials
remain nonzero for both managers without a dependency-script marker. Each adversarial case has an
approved-fixture positive control using the same registry and policy inputs.

It is deliberately not a registry client or a package-release interface. Verdaccio owns registry
protocol behavior; this module owns only temporary process, configuration, archive, and proof
lifecycle.

The staging directory and proof root must both be outside the Karst checkout. The Karst tree
must be clean and its `HEAD` must equal the full commit recorded by release assembly.

```sh
node tools/standalone-distribution/run.mjs \
  --staging /absolute/path/to/karst-staging \
  --proof-root /absolute/path/to/empty-proof-root
```

The default command runs only the pnpm 12 lane. Explicit release qualification adds the npm lane
with `--managers npm,pnpm`; routine CI does not run this harness.

The command prints one JSON receipt, writes the same evidence to `receipt.json` in the proof root,
and removes its Verdaccio process. It intentionally retains the proof root, including the exact
archive, registry storage, and parameterized manager lane evidence, for later outside-checkout proof tasks.

npm refuses to send a publish request without an auth-shaped client setting, even when Verdaccio's
local package rule permits anonymous publication. The harness therefore writes one random,
non-account publish token only to its mode-0600 temporary client npmrc. Verdaccio treats it as the
anonymous loopback publisher. The harness removes that npmrc immediately after both observed stored
tags are removed, proves the token is absent from staging, tracked source, registry storage and retained
proof files, then writes an uncredentialed npmrc for read-only acquisition. No generated project or
receipt receives the token.

Verdaccio assigns `latest` when its filesystem storage sees the first local package version, in
addition to npm's explicitly computed commit tag. During that unavoidable tagged interval the
harness performs no acquisition. It accepts exactly those two names pointing at the exact version,
removes both through separate successful `npm dist-tag rm` commands, and then requires the only
visible tag to be Verdaccio's reappearing synthesized `latest` at that same immutable version. The harness never acquires by
that tag: its acquisition interface accepts only the full commit-derived version.
