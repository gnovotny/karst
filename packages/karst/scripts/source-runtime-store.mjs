/**
 * The checkout's source runtimes, one directory per exact source bytes, and the record of which
 * processes use each. A build for changed bytes adds a directory instead of replacing the one a
 * running `dev` reads; a runtime is removed once no live process uses it.
 *
 * Layout under `store`: `<key>/` is a runtime, `.users/<pid>` names the runtime that process uses
 * and the project whose service it hosts, `.removing-*` is a runtime being deleted.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const USERS = ".users";

/** The store of the checkout at `checkout`. */
export function sourceRuntimeStore(checkout) {
  return join(checkout, ".karst/source-runtimes");
}

export function sourceRuntimeKey(digest, commit, npmVersion) {
  return createHash("sha256")
    .update([digest, commit, npmVersion].join("\0"))
    .digest("hex")
    .slice(0, 16);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // The process exists but belongs to another user.
    return error?.code === "EPERM";
  }
}

/** Record that this process uses runtime `key`, and hosts the service of `project` when given. */
export async function holdSourceRuntime(store, key, project) {
  const users = join(store, USERS);
  await mkdir(users, { recursive: true });
  // Renamed into place: a reader never sees a partly written record.
  const partial = join(users, `.partial-${globalThis.crypto.randomUUID()}`);
  await writeFile(
    partial,
    JSON.stringify({ runtime: key, ...(project === undefined ? {} : { service: project }) }),
  );
  await rename(partial, join(users, String(process.pid)));
}

/** The records of live processes. A dead process's record is removed. */
async function liveUsers(store) {
  const users = join(store, USERS);
  const live = [];
  for (const name of await readdir(users).catch(() => [])) {
    if (!/^\d+$/u.test(name)) continue;
    if (!alive(Number(name))) {
      await rm(join(users, name), { force: true });
      continue;
    }
    try {
      live.push(JSON.parse(await readFile(join(users, name), "utf8")));
    } catch {
      // Its process exited and another sweep removed it.
    }
  }
  return live;
}

/** The runtime used by the live process that hosts `project`'s service. */
export async function serviceSourceRuntimeKey(store, project) {
  return (await liveUsers(store)).find((user) => user.service === project)?.runtime;
}

/** Remove every runtime that is neither `keep` nor used by a live process. */
export async function sweepSourceRuntimes(store, keep) {
  const used = new Set([keep, ...(await liveUsers(store)).map((user) => user.runtime)]);
  for (const name of await readdir(store)) {
    if (name === USERS || used.has(name)) continue;
    let removing = join(store, name);
    if (!name.startsWith(".removing-")) {
      // Renamed first: a partly removed runtime never sits under a name a build would reuse.
      removing = join(store, `.removing-${globalThis.crypto.randomUUID()}`);
      try {
        await rename(join(store, name), removing);
      } catch {
        // Another sweep took it.
        continue;
      }
    }
    await rm(removing, { recursive: true, force: true });
  }
}
