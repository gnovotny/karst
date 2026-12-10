# Dyad machine resource collector

Karst ports Dyad's machine CPU and memory collector into `src/system-resource-usage.ts`, which Helm's Resources tab
reads on the Node runtime, and its tests into `test/system-resource-usage.test.ts`. Ported verbatim where it applies:
the CPU delta over every logical CPU, `/proc/meminfo` on Linux and `os.totalmem()`/`os.freemem()` elsewhere. The
Windows helper and macOS `vm_stat` branches, and their tests, are not ported.

Source: https://github.com/dyad-sh/dyad/tree/bc4f2af5c873

Upstream files: `src/utils/system_resource_usage.ts` and `src/utils/system_resource_usage.test.ts`. Both lie outside
`src/pro/`, so they are Apache-2.0 under the upstream LICENSE. Nothing from `src/pro/` is copied.

Upstream NOTICE: "Dyad. Copyright (c) Dyad contributors." Licensed under the Apache License, Version 2.0; see the
adjacent LICENSE.
