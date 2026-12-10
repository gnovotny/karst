// vitest.slow.config.ts — the slow lane (§②). `pnpm test:slow`, run by the CI `test` job.
// `vitest.lanes.ts` explains the lanes and builds this one from `SLOW_TESTS`.
import { SLOW_TESTS } from "./vitest.shared";
import { laneConfig } from "./vitest.lanes";

/** Long poles first: two from the `35e6f6f28` browser lane, then by duration in the `49a54a0d2` slow lane. */
const SLOW_FIRST = [
  "packages/cli/test/dependency-reload.test.ts",
  "packages/project-service/test/project-template-gate.test.ts",
  "packages/project-service/test/history-sourced-runtime.test.ts",
  "packages/project-service/test/program-lifecycle-integration.test.ts",
  "packages/project-service/test/program-generation-real-pi.test.ts",
  "packages/project-service/test/helm-session-real-pi.test.ts",
  "packages/project-service/test/configuration-style-recovery.test.ts",
  "packages/project-service/test/ssr-configuration-restart.test.ts",
  "packages/project-service/test/local-process-pglite.test.ts",
];

export default laneConfig({ label: "slow", tests: SLOW_TESTS, first: SLOW_FIRST });
