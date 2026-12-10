// The production PGlite Worker (`providers/pglite-worker.mjs`) on its OPFS store, driven over its
// MessagePort protocol as the service process's `browser-pglite-remote.ts` drives it: a committed write survives
// terminate(), a second writer is refused with KST_BROWSER_RUNTIME_DATABASE_LOCKED, a missing store file refuses the open, and
// a Worker left blocked inside a state checkpoint for a page reload to end keeps committed rows
// (#1036). Each Worker is a fresh dedicated Worker, as each service process launch is.
import { imageBootConfig } from "../image-boot-config.js";

const REPLY_TIMEOUT_MS = 120_000;
/** The primary state truncated, its backup not yet removed: the cut with the most to lose. */
const CHECKPOINT_CUT = "state.txt:truncate";
const hex = () => crypto.randomUUID().replaceAll("-", "");

function store() {
  const id = hex();
  return { storeName: `opfs-ahp://.karst-pglite-${id}`, directory: `.karst-pglite-${id}` };
}

/** Starts one Worker in `mode`; resolves with its first answer and a request function. */
function start(url, mode, target) {
  const worker = new Worker(url, { type: "module" });
  const channel = new MessageChannel();
  const port = channel.port1;
  const pending = new Map();
  let nextId = 0;
  let first;
  let stopped;
  let arm;
  let answerTimer;
  const cut = new Promise((resolve) => {
    stopped = resolve;
  });
  const armed = new Promise((resolve) => {
    arm = resolve;
  });
  worker.onmessage = ({ data }) => {
    if (data.kind === "checkpoint-cut") {
      clearTimeout(answerTimer);
      stopped(data.stage);
    }
    if (data.kind === "checkpoint-armed") arm();
  };
  const answered = new Promise((resolve, reject) => {
    first = resolve;
    worker.onerror = (event) => reject(new Error(`PGlite Worker failed: ${event.message}`));
    answerTimer = setTimeout(
      () => reject(new Error(`PGlite Worker ${mode} did not answer`)),
      REPLY_TIMEOUT_MS,
    );
  });
  port.onmessage = ({ data }) => {
    if (typeof data?.id === "number") {
      pending.get(data.id)?.(data);
      pending.delete(data.id);
    } else {
      clearTimeout(answerTimer);
      first(data);
    }
  };
  worker.postMessage({ kind: "start", mode, storeName: target.storeName, workerIdentity: hex() }, [
    channel.port2,
  ]);
  const request = (kind, fields = {}) =>
    new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      port.postMessage({ id, kind, ...fields });
    });
  const terminate = () => {
    clearTimeout(answerTimer);
    port.close();
    worker.terminate();
  };
  return {
    answered,
    request,
    terminate,
    cut,
    async armCheckpoint() {
      worker.postMessage({ kind: "arm-checkpoint" });
      await armed;
    },
  };
}

async function ok(answer) {
  const value = await answer;
  if (!value.ok) throw new Error(`PGlite Worker refused: ${JSON.stringify(value.error)}`);
  return value.value;
}

/** Opens `target`; on a held store retries until `deadline`, recording each refusal. */
async function open(url, target, deadline = Date.now()) {
  const refusals = [];
  for (;;) {
    const writer = start(url, "open", target);
    const first = await writer.answered;
    if (first.kind === "ready") return { writer, refusals };
    writer.terminate();
    refusals.push(first.error);
    if (first.error?.code !== "KST_BROWSER_RUNTIME_DATABASE_LOCKED" || Date.now() >= deadline)
      return { first, refusals };
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function write(writer, token) {
  await ok(
    writer.request("exec", {
      sql: "create table if not exists probe (id serial primary key, token text)",
    }),
  );
  const { transaction } = await ok(writer.request("begin", { transaction: "t1" }));
  await ok(
    writer.request("query", {
      transaction,
      sql: "insert into probe (token) values ($1)",
      params: [token],
    }),
  );
  await ok(writer.request("commit", { transaction }));
}

async function rows(writer) {
  return (
    await ok(writer.request("query", { sql: "select token from probe order by id" }))
  ).rows.map((row) => row.token);
}

/** The path of the largest file under `directory`. */
async function largestFile(directory) {
  let largest = { name: "", size: -1 };
  const walk = async (handle, prefix) => {
    for await (const [name, child] of handle.entries()) {
      if (child.kind === "directory") {
        await walk(child, `${prefix}${name}/`);
        continue;
      }
      const size = (await child.getFile()).size;
      if (size > largest.size) largest = { name: `${prefix}${name}`, size };
    }
  };
  await walk(directory, "");
  return largest.name;
}

export default async function pgliteOpfsStore({ action, target: suppliedTarget } = {}) {
  const { version } = await imageBootConfig();
  const url = `/host/image/${version}/providers/pglite-worker.mjs`;
  const root = await navigator.storage.getDirectory();
  const target = suppliedTarget ?? store();
  if (action === "checkpoint-reopen") {
    const reopened = await open(url, target, Date.now() + 10_000);
    if (!reopened.writer) throw new Error(JSON.stringify(reopened.first));
    const tokens = await rows(reopened.writer);
    await ok(reopened.writer.request("close"));
    reopened.writer.terminate();
    return { rows: tokens };
  }
  if (action === "checkpoint-cut") {
    const seed = await open(url, target);
    await write(seed.writer, "checkpoint-committed");
    await ok(seed.writer.request("close"));
    seed.writer.terminate();
    const instrumented = `/host/workers/pglite-checkpoint-worker.js?${new URLSearchParams({ version, stage: CHECKPOINT_CUT })}`;
    const deadline = Date.now() + 15_000;
    for (;;) {
      const writer = start(instrumented, "open", target);
      let timeout;
      const stalled = new Promise((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error(`checkpoint ${CHECKPOINT_CUT} did not reach its cut`)),
          Math.max(0, deadline - Date.now()),
        );
      });
      try {
        // A terminated Worker's lock can outlive terminate(): retry the coded refusal.
        const answer = await Promise.race([writer.answered, stalled]);
        if (answer.error?.code === "KST_BROWSER_RUNTIME_DATABASE_LOCKED" && Date.now() < deadline) {
          writer.terminate();
          await new Promise((resolve) => setTimeout(resolve, 25));
          continue;
        }
        if (answer.kind !== "ready") throw new Error(JSON.stringify(answer));
        await Promise.race([writer.armCheckpoint(), stalled]);
        void writer.request("exec", { sql: "select 1" });
        // This Worker stays blocked inside the truncate; the page's reload ends it.
        await Promise.race([writer.cut, stalled]);
        return { target };
      } catch (error) {
        writer.terminate();
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  const result = {};

  // A committed transaction survives terminate() right after its commit answer; the next Worker
  // opens at once, as a restarted service process does.
  const first = await open(url, target);
  if (!first.writer) throw new Error(`first open refused: ${JSON.stringify(first.first)}`);
  await write(first.writer, "committed");
  first.writer.terminate();
  const reopened = await open(url, target, Date.now() + 10_000);
  if (!reopened.writer) throw new Error(`reopen refused: ${JSON.stringify(reopened.first)}`);
  result.afterTerminate = { rows: await rows(reopened.writer), refusals: reopened.refusals };

  // A second writer while the first holds the store is refused by the Web Lock.
  const locked = start(url, "open", target);
  result.secondByLock = await locked.answered;
  locked.terminate();
  await ok(reopened.writer.request("close"));
  reopened.writer.terminate();
  // A PGlite that holds the files without the lock (as a terminated writer's unreleased handles
  // do): the writer gets the lock and is refused by OPFS itself.
  const holder = new Worker("/host/workers/pglite-worker.js", { type: "module" });
  await new Promise((resolve, reject) => {
    holder.onmessage = ({ data }) =>
      data.ok ? resolve() : reject(new Error(JSON.stringify(data.error)));
    holder.postMessage({ cmd: "open", dbName: target.directory, imageVersion: version });
  });
  const unlocked = start(url, "open", target);
  result.secondByHandles = await unlocked.answered;
  unlocked.terminate();
  holder.terminate();

  // close() releases every handle before the lock: the next open succeeds at once. After the
  // lockless holder's termination the browser may still be releasing its handles.
  const afterClose = await open(url, target, Date.now() + 10_000);
  result.afterClose = afterClose.writer
    ? { rows: await rows(afterClose.writer), refusals: afterClose.refusals }
    : { refused: afterClose.first };
  if (afterClose.writer) {
    await ok(afterClose.writer.request("close"));
    afterClose.writer.terminate();
  }

  // A store file missing from OPFS: the VFS would log it and continue; the Worker refuses the open.
  const data = await (await root.getDirectoryHandle(target.directory)).getDirectoryHandle("data");
  const missing = await largestFile(data);
  await data.removeEntry(missing);
  const broken = start(url, "open", target);
  result.missingFile = { name: missing, answer: await broken.answered };
  broken.terminate();
  return result;
}
