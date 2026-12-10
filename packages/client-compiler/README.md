# @karst/client-compiler

Compiles admitted authored TypeScript/JSX into Solid ES modules and patches. The compiler owns
source/site correspondence, stable library partitions, attachment emission, source maps and
compiler worker execution. Babel, esbuild and Rolldown run here on Node.

The root exports compile contracts and emit/transform functions. Dedicated subpaths expose
installed library building and extension, attachment contracts/hooks, session compilation and
source-only compilation. `./server` configures native single-flight handling; `./ui-render`
executes compiled server UI with an injected Solid runtime.

Browser installation and patch execution live in `@karst/client-runtime/image`. Shared
compiler/server/browser contracts come from `@karst/client-runtime/image-shared`.
[Client delivery](../../docs/specs/client-delivery.md) and [Data](../../docs/specs/data.md) own the
corresponding contracts; the [routing table](../../docs/specs/README.md#routing) names the conformance
tests.
