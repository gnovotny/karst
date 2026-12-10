// vitest.browser.config.ts — the browser lane. `pnpm test:browser`, run by the CI `test` job
// after the slow lane. `vitest.lanes.ts` explains the lanes and builds this one from
// `BROWSER_TESTS`, whose order it starts them in.
import { BROWSER_CPU_SHARE, BROWSER_TESTS, BROWSER_WORKER_MEMORY } from "./vitest.shared";
import { laneConfig } from "./vitest.lanes";

export default laneConfig({
  label: "browser",
  tests: BROWSER_TESTS,
  first: BROWSER_TESTS,
  workers: { cpuShare: BROWSER_CPU_SHARE, workerMemory: BROWSER_WORKER_MEMORY },
});
