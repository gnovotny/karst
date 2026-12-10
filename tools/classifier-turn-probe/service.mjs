/**
 * The classifier turn probe's service child, forked by `driver.mjs`: a ui-demo project under
 * `startNodeProjectService` in `PROBE_MODE` boundary mode (default `worker`: serving on this main
 * thread, authoring in its Worker). For each `begin`/`end` window it reports this thread's CPU
 * (schedstat of tid == pid), event-loop utilization, the event-loop delay max (1 ms resolution)
 * and, with PROBE_PROFILE=1, a main-thread CPU profile sampled at 100 µs (this isolate only; the
 * Worker's isolate is not sampled).
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

const SCRIPTED_URL = process.env.PROBE_SCRIPTED_URL;
const PROFILE = process.env.PROBE_PROFILE === "1";
const OUT = process.env.PROBE_OUT;
const MODE = process.env.PROBE_MODE ?? "worker";

const { embeddedTemplate, materializeTemplate } = await import("../../packages/cli/src/create.ts");
const fx = await import("../../packages/project-service/test/project-dependencies-fixture.ts");
const { startNodeProjectService } =
  await import("../../packages/project-service/src/node-project-service.ts");
const { validateProjectRoot } = await import("../../packages/project-service/src/project-root.ts");
const { nodeProjectRootFileSystem } =
  await import("../../packages/project-service/src/node-adapters.ts");
const { classifierStoresAt, piAgentDirectoryPaths } =
  await import("../../packages/project-service/src/classifier-stores.ts");
const { savePiApiKey } =
  await import("../../packages/project-service/test/helpers/classifier-test-stores.ts");
const { reserveLoopbackPort } =
  await import("../../packages/project-service/src/local-process-lifecycle.ts");

const parent = await mkdtemp(join(tmpdir(), "karst-classifier-probe-"));
const root = join(parent, "ui-demo-app");
await materializeTemplate(
  root,
  embeddedTemplate(
    "ui-demo-app",
    `0.0.0-dev.g${"0".repeat(40)}`,
    "npm",
    "11.18.0",
    "http://127.0.0.1:1/",
    [],
    true,
    "ui-demo",
  ),
);
await fx.installTestReleasePackages(root);
await fx.installTestBuiltCatalog(root, { externalLucide: true });
const installed = await fx.installTestDependencies(root, undefined, {
  declarationPackages: [fx.TEST_LUCIDE_PACKAGE],
});
const project = await validateProjectRoot(root, nodeProjectRootFileSystem);

// The classifier's stores as production lays them out (wire log kept, default settings: spell
// check on), the project route `classifier-only`, a TypeSafe key, and Pi's models.json pointing
// TypeSafe at the driver's scripted System One server (the Pi Worker does the fetch).
const agentDir = join(root, "agent");
const stores = classifierStoresAt(
  { path: join(project.karstDirectory, "state", "classifier.json") },
  piAgentDirectoryPaths(agentDir),
);
await stores.routes.update((current) => ({ ...current, route: "classifier-only" }));
await savePiApiKey(root, "probe-classifier-key");
await mkdir(agentDir, { recursive: true });
await writeFile(
  join(agentDir, "models.json"),
  JSON.stringify({ providers: { typesafe: { baseUrl: SCRIPTED_URL } } }),
);

const browserPort = await reserveLoopbackPort();
const fakePi = join(process.cwd(), "packages/project-service/test/helpers/fake-pi-rpc.mjs");
const service = await startNodeProjectService(
  project,
  { browserPort },
  {
    ...fx.TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
    boundaryMode: MODE,
    ...(MODE === "worker" ? {} : { projectDependencies: installed }),
    helmLaunch: {
      classifierStores: () => stores,
      preferences: {
        read: async () => ({ harness: "pi", model: "fake/fake-model", reasoning: "low" }),
        replace: async () => undefined,
      },
      ambientEnv: { PATH: process.env.PATH, HOME: root },
      spawn: (command, env) =>
        spawn(process.execPath, [fakePi, ...command.argv], {
          cwd: command.cwd,
          env: {
            ...env,
            PI_FAKE_SCENARIO: JSON.stringify({
              initialThinkingLevel: "off",
              availableThinkingLevels: ["off"],
            }),
          },
          stdio: ["pipe", "pipe", "pipe"],
        }),
      piExtensionPath: () => "/opt/karst/pi-mcp-extension.js",
      stopGraceMs: 300,
    },
  },
);

// ---- the probe ----
const mainTid = process.pid;
const threadCpuNs = () =>
  Number(readFileSync(`/proc/self/task/${mainTid}/schedstat`, "utf8").split(" ")[0]);
const load1 = () => Number(readFileSync("/proc/loadavg", "utf8").split(" ")[0]);
const eld = monitorEventLoopDelay({ resolution: 1 });
const session = PROFILE ? new Session() : undefined;
if (session !== undefined) {
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.setSamplingInterval", { interval: 100 });
}
let window;

async function onMessage(message) {
  if (message.kind === "begin") {
    if (session !== undefined) await session.post("Profiler.start");
    eld.reset();
    eld.enable();
    window = {
      label: message.label,
      cpu: threadCpuNs(),
      elu: performance.eventLoopUtilization(),
      t: performance.now(),
    };
    process.send({ kind: "begun", load1: load1() });
  } else if (message.kind === "end") {
    const cpu = threadCpuNs() - window.cpu;
    const elu = performance.eventLoopUtilization(window.elu);
    const wall = performance.now() - window.t;
    eld.disable();
    let profilePath;
    if (session !== undefined) {
      const { profile } = await session.post("Profiler.stop");
      profilePath = join(OUT, `${window.label}.cpuprofile`);
      await writeFile(profilePath, JSON.stringify(profile));
    }
    process.send({
      kind: "ended",
      label: window.label,
      wallMs: wall,
      mainCpuMs: cpu / 1e6,
      eluActiveMs: elu.active,
      eldMaxMs: eld.max / 1e6,
      eldP99Ms: eld.percentile(99) / 1e6,
      load1: load1(),
      heapUsedMb: Math.round(process.memoryUsage().heapUsed / 2 ** 20),
      profilePath,
    });
    window = undefined;
  } else if (message.kind === "close") {
    await service.close().catch((error) => console.error(error));
    process.send({ kind: "closed" });
    process.exit(0);
  }
}
process.on("message", (message) => void onMessage(message));

process.send({ kind: "ready", browserUrl: service.browserUrl, root, parent });
