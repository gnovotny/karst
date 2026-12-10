/**
 * Real-host probe of the macOS `@karst/os` ports: process locks, process identity and the owned
 * directory. Run by `check.sh` as `node --import tsx tools/macos-check/probe.mts`; prints one
 * PASS/FAIL line per check and exits 1 when any fails. `child-lock <name>` is its own child mode.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  nodeOwnedDirectory,
  nodeProcessIdentity,
  nodeProcessLocks,
} from "../../packages/os/src/node/index.js";

const SELF = fileURLToPath(import.meta.url);

if (process.argv[2] === "child-lock") {
  const hold = await nodeProcessLocks.acquire(process.argv[3]!, { waitMs: 0 });
  process.stdout.write(hold === undefined ? "held-elsewhere\n" : "acquired\n");
  await hold?.release();
  process.exit(0);
}

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  process.stdout.write(`${ok ? "PASS" : "FAIL"} ${name}${detail === "" ? "" : `: ${detail}`}\n`);
}

function run(args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", ...args], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.once("error", reject);
    child.once("exit", () => resolve(out.trim()));
  });
}

check("platform is darwin", process.platform === "darwin", process.platform);

// Locks: O_EXLOCK must conflict within this process and across processes, and free on release.
const name = `karst/macos-check/${process.pid}`;
const first = await nodeProcessLocks.acquire(name, { waitMs: 0 });
check("lock: first acquire", first !== undefined);
const second = await nodeProcessLocks.acquire(name, { waitMs: 0 });
check("lock: second acquire in the same process is refused", second === undefined);
await second?.release();
check(
  "lock: another process is refused while held",
  (await run([SELF, "child-lock", name])) === "held-elsewhere",
);
const waited = Date.now();
const timed = await nodeProcessLocks.acquire(name, { waitMs: 300 });
check("lock: waitMs times out while held", timed === undefined && Date.now() - waited >= 250);
await first?.release();
check(
  "lock: another process acquires after release",
  (await run([SELF, "child-lock", name])) === "acquired",
);

// Identity: self() and of(pid) agree; a child's facts read through ps; a reaped child is null.
const self = nodeProcessIdentity.self();
const ofSelf = await nodeProcessIdentity.of(process.pid);
check(
  "identity: self() equals of(own pid)",
  JSON.stringify(self) === JSON.stringify(ofSelf),
  JSON.stringify(ofSelf),
);
check(
  "identity: executable is node",
  ofSelf !== null && basename(ofSelf.executable.path).startsWith("node"),
  ofSelf?.executable.path ?? "null",
);
const marker = "mac-check-Café ünïcode";
const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)", marker], {
  stdio: "ignore",
});
await new Promise((resolve) => setTimeout(resolve, 300));
const childIdentity = await nodeProcessIdentity.of(sleeper.pid!);
check("identity: live child is found", childIdentity !== null);
check(
  "identity: startTime(pid) matches of(pid)",
  childIdentity !== null &&
    (await nodeProcessIdentity.startTime(sleeper.pid!)) === childIdentity.startTime,
);
const command = await nodeProcessIdentity.commandLine(sleeper.pid!);
check(
  "identity: command line keeps a non-ASCII argument exactly",
  command !== null && command.join(" ").includes(marker),
  JSON.stringify(command),
);
sleeper.kill();
await new Promise((resolve) => sleeper.once("exit", resolve));
check("identity: reaped child is null", (await nodeProcessIdentity.of(sleeper.pid!)) === null);

// Owned directory: path-retaining on macOS; names resolve inside the opened directory.
check("owned directory: path-retaining on darwin", !nodeOwnedDirectory.resolvesThroughDescriptor);
const root = await mkdtemp(join(tmpdir(), "karst-macos-check-"));
try {
  await writeFile(join(root, "probe.txt"), "ok");
  const directory = await nodeOwnedDirectory.openPath(
    root,
    constants.O_RDONLY | constants.O_DIRECTORY,
  );
  const file = await nodeOwnedDirectory.open(directory, "probe.txt", constants.O_RDONLY);
  check(
    "owned directory: opens a name inside the held directory",
    (await file.readFile("utf8")) === "ok",
  );
  await file.close();
  await writeFile(join(root, "source.txt"), "published");
  await nodeOwnedDirectory.publishNoReplace(directory, "source.txt", "dest.txt");
  check(
    "owned directory: publishNoReplace",
    (await readFile(join(root, "dest.txt"), "utf8")) === "published",
  );
  await directory.close();
} finally {
  await rm(root, { recursive: true, force: true });
}

process.stdout.write(failures === 0 ? "probe: all passed\n" : `probe: ${failures} failed\n`);
process.exit(failures === 0 ? 0 : 1);
