// Keep the upstream primordials initializer ahead of the runtime graph. The bundler
// may inject imports into index.ts; this tiny entry has no injectable globals.
// First of all: every proxy created in this worker must be recorded (see ./proxies.ts).
import "./proxies";
import "./node-core/early-import";
import "./platform-primordials";
import "./index";
