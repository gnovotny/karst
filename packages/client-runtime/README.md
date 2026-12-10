# @karst/client-runtime

Owns browser execution: admitted-module evaluation, application and program client mounting,
invocation/query transport, page capture, styling and successor reconciliation.

The existing root and transport/mount subpaths remain independent of Solid. `./image` owns
the installed Solid client program: boot, hydration, module installation, patch transactions,
managed-query refresh and the emitted `_$` context methods. It is delivered as a separate
module; the browser shell reaches it through its loaded namespace and `installedClientImagePort`.
`./image-shared` exposes Solid-free contracts shared with `@karst/client-compiler` and server
rendering. The root does not re-export either image boundary.

Karst-managed disposal remains transactional. State survives exact-successor reload only
through admitted correspondence. Image module evaluation retains the duplicate-reactive-instance
guard. [Client delivery](../../docs/specs/client-delivery.md), [Execution](../../docs/specs/execution.md)
and [Data](../../docs/specs/data.md) own these contracts; the
[routing table](../../docs/specs/README.md#routing) names the conformance tests.
