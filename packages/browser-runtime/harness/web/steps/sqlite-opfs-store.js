// The production SQLite Worker (`providers/sqlite-worker.mjs`) on its OPFS store, driven over its
// MessagePort protocol as the service process drives it. A thin driver: `sqlite-opfs-store.test.ts`
// sends each message from Node, so every statement of a case executes in this Worker. A case that
// abandons this page first uses it through its own page's copy of this module.
import { imageBootConfig } from "../image-boot-config.js";

const REPLY_TIMEOUT_MS = 120_000;
const workers = new Map();
let nextHandle = 0;
const holders = new Map();

function workerUrl(version, { faults, checkpoint }) {
  if (faults !== undefined && faults !== false) {
    const options = faults === true ? {} : faults;
    return `/host/workers/sqlite-fault-worker.js?${new URLSearchParams({ version, ...options })}`;
  }
  if (checkpoint !== undefined && checkpoint !== false) {
    const options = checkpoint === true ? {} : checkpoint;
    return `/host/workers/sqlite-checkpoint-worker.js?${new URLSearchParams({ version, ...options })}`;
  }
  return `/host/image/${version}/providers/sqlite-worker.mjs`;
}

async function start({ start: message, faults, checkpoint, releaseHolderOnRefusal }) {
  const { version } = await imageBootConfig();
  const worker = new Worker(workerUrl(version, { faults, checkpoint }), { type: "module" });
  const channel = new MessageChannel();
  const handle = ++nextHandle;
  const state = {
    worker,
    port: channel.port1,
    pending: new Map(),
    events: [],
    refusals: [],
    nextId: 0,
    waiting: new Map(),
  };
  workers.set(handle, state);
  const first = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`SQLite Worker ${message?.mode} did not answer`)),
      REPLY_TIMEOUT_MS,
    );
    const settle = (value) => {
      if (state.first !== undefined) return false;
      state.first = value;
      clearTimeout(timer);
      resolve(value);
      return true;
    };
    worker.onerror = (event) => reject(new Error(`SQLite Worker failed: ${event.message}`));
    worker.onmessage = ({ data }) => {
      if (data?.kind === "handle-refused") {
        state.refusals.push(data.name);
        // After this refusal, so the Worker can only open by trying again.
        if (releaseHolderOnRefusal !== undefined && state.refusals.length === 1) {
          void release({ holder: releaseHolderOnRefusal });
        }
      }
      if (data?.kind === "checkpoint-cut") {
        state.cut = data;
        // A stage reached during the open answers the start itself.
        settle(data);
      }
      state.waiting.get(data?.kind)?.(data);
    };
    state.port.onmessage = ({ data }) => {
      if (typeof data?.id === "number") {
        state.pending.get(data.id)?.(data);
        state.pending.delete(data.id);
      } else if (!settle(data)) {
        state.events.push(data);
      }
    };
    worker.postMessage(message, [channel.port2]);
  });
  return { handle, first };
}

function request({ handle, message }) {
  const state = workers.get(handle);
  return new Promise((resolve, reject) => {
    const id = ++state.nextId;
    const timer = setTimeout(
      () => reject(new Error(`SQLite Worker did not answer ${message.kind}`)),
      REPLY_TIMEOUT_MS,
    );
    state.pending.set(id, (reply) => {
      clearTimeout(timer);
      resolve(reply);
    });
    state.port.postMessage({ id, ...message });
  });
}

/** Posted in one task, so the Worker sees the later ones before an earlier one finishes. */
function requestsTogether({ handle, messages }) {
  return Promise.all(messages.map((message) => request({ handle, message })));
}

function nextEvent(state, kind) {
  return new Promise((resolve) => {
    state.waiting.set(kind, resolve);
  });
}

function arm({ handle, fault }) {
  const state = workers.get(handle);
  const armed = nextEvent(state, "fault-armed");
  state.worker.postMessage({ kind: "arm-fault", fault });
  return armed.then(() => true);
}

function armCut({ handle, cut }) {
  const state = workers.get(handle);
  const armed = nextEvent(state, "cut-armed");
  state.worker.postMessage({ kind: "arm-cut", cut });
  return armed.then(() => true);
}

/** Sends the messages and answers once the armed stage froze the Worker, with what it had answered. */
async function runUntilCut({ handle, messages }) {
  const state = workers.get(handle);
  const answered = [];
  const replies = messages.map((message, index) =>
    request({ handle, message }).then((reply) => {
      if (!reply.terminated) answered.push({ index, ok: reply.ok, error: reply.error });
    }),
  );
  const finished = Promise.all(replies).then(() => undefined);
  const cut = await Promise.race([
    state.cut ?? nextEvent(state, "checkpoint-cut"),
    finished,
    new Promise((resolve) => setTimeout(resolve, REPLY_TIMEOUT_MS)),
  ]);
  return { cut, answered };
}

/** Answers once the armed stage froze the Worker, in work that follows its answers. */
function untilCut({ handle }) {
  const state = workers.get(handle);
  return Promise.race([
    state.cut ?? nextEvent(state, "checkpoint-cut"),
    new Promise((resolve) => setTimeout(resolve, REPLY_TIMEOUT_MS)),
  ]);
}

function terminate({ handle }) {
  const state = workers.get(handle);
  workers.delete(handle);
  state?.port.close();
  state?.worker.terminate();
  // Nothing answers now.
  for (const settle of state?.pending.values() ?? []) settle({ terminated: true });
  return true;
}

async function lockHeld({ storeName }) {
  const lock = `karst/sqlite/${storeName.slice(".karst-sqlite-".length)}`;
  const { held } = await navigator.locks.query();
  return held.some(({ name }) => name === lock);
}

/**
 * Answers once a killed Worker has really gone. Chrome ends a Worker stopped inside `Atomics.wait` only
 * by its forcible termination, 2 s after `terminate()` and a page's reload, and holds its lock
 * until then; the files were left as they stand at the cut. Answers the wait in milliseconds.
 */
async function untilReleased({ storeName }) {
  const started = performance.now();
  const lock = `karst/sqlite/${storeName.slice(".karst-sqlite-".length)}`;
  for (;;) {
    const { held } = await navigator.locks.query();
    if (!held.some(({ name }) => name === lock)) return performance.now() - started;
    if (performance.now() - started > REPLY_TIMEOUT_MS) throw new Error(`${lock} stayed held`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function removeStore({ storeName }) {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(storeName, { recursive: true });
  return true;
}

/**
 * Each slot of the store as its header names it, read from outside the VFS: its name, that path, and what
 * follows the header. A killed Worker's handles close a moment later, and a file with a live handle cannot
 * be read.
 */
async function storeSlots(storeName) {
  const root = await navigator.storage.getDirectory();
  const store = await root.getDirectoryHandle(storeName);
  const opaque = await store.getDirectoryHandle(".opaque");
  const slots = [];
  for await (const [name, entry] of opaque) {
    let file;
    for (let attempt = 0; file === undefined; attempt += 1) {
      try {
        file = await entry.getFile();
      } catch (error) {
        if (attempt === 25) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const header = bytes.subarray(0, 512);
    slots.push({
      name,
      path: new TextDecoder().decode(header.subarray(0, Math.max(header.indexOf(0), 0))),
      body: bytes.subarray(4096),
    });
  }
  return slots;
}

/** Each slot's path, with whether its bytes hold `marker`. */
async function storeFiles({ storeName, marker }) {
  return (await storeSlots(storeName)).map(({ path, body }) => ({
    path,
    marker: marker !== undefined && new TextDecoder("latin1").decode(body).includes(marker),
  }));
}

/** The byte length of logical file `path`, or null when no slot holds it. */
async function fileBytes({ storeName, path }) {
  return (await storeSlots(storeName)).find((slot) => slot.path === path)?.body.byteLength ?? null;
}

function holderRequest(holder, message) {
  return new Promise((resolve, reject) => {
    holder.onmessage = ({ data }) =>
      data.ok ? resolve(true) : reject(new Error(`holder ${data.cmd}: ${data.error}`));
    holder.postMessage(message);
  });
}

async function hold({ storeName, path }) {
  const holder = new Worker("/host/workers/sqlite-worker-holder.js", { type: "module" });
  await holderRequest(holder, { cmd: "hold", storeName, path });
  const handle = ++nextHandle;
  holders.set(handle, holder);
  return { holder: handle };
}

async function release({ holder }) {
  const worker = holders.get(holder);
  holders.delete(holder);
  if (worker === undefined) return false;
  await holderRequest(worker, { cmd: "release" });
  worker.terminate();
  return true;
}

/**
 * Commits generation after generation until the page goes: each rewrites every row and adds one, so a
 * crash at any moment leaves a WAL whose last frames may be torn, and a whole generation is visible.
 */
function writeLoop({ handle }) {
  const state = workers.get(handle);
  state.acknowledged = 0;
  const statement = (transaction, sql) => ({
    kind: "query",
    transaction,
    sql,
    params: [],
    rowMode: "object",
    expectation: "affected-rows",
  });
  void (async () => {
    for (let generation = 1; ; generation += 1) {
      const transaction = `generation-${generation}`;
      const send = (message) => request({ handle, message });
      await send({ kind: "begin", transaction, mode: "write" });
      await send({ kind: "control", transaction, sql: "pragma cache_size=2" });
      await send(
        statement(
          transaction,
          `update probe set note = 'generation-${generation}-' || printf('%0200d', id)`,
        ),
      );
      await send(
        statement(
          transaction,
          `insert into probe (id, note) values (${-generation}, 'generation-${generation}-')`,
        ),
      );
      await send({ kind: "commit", transaction });
      state.acknowledged = generation;
    }
  })().catch(() => undefined);
  return true;
}

const REGISTRY_RECORDS = "records";

function openRegistry(name) {
  return new Promise((resolve, reject) => {
    const opened = indexedDB.open(name, 1);
    opened.onsuccess = () => resolve(opened.result);
    opened.onerror = () => reject(opened.error);
  });
}

/** The one record of a browser store registry, as the service process stores it. */
async function registryRead({ name }) {
  const db = await openRegistry(name);
  try {
    return await new Promise((resolve, reject) => {
      const store = db.transaction(REGISTRY_RECORDS, "readonly").objectStore(REGISTRY_RECORDS);
      const keys = store.getAllKeys();
      const values = store.getAll();
      values.onsuccess = () =>
        resolve({ key: keys.result[0], text: new TextDecoder().decode(values.result[0]) });
      values.onerror = () => reject(values.error);
    });
  } finally {
    db.close();
  }
}

async function registryWrite({ name, key, text }) {
  const db = await openRegistry(name);
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(REGISTRY_RECORDS, "readwrite");
      transaction.objectStore(REGISTRY_RECORDS).put(new TextEncoder().encode(text), key);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    return true;
  } finally {
    db.close();
  }
}

export default function sqliteOpfsStore(input) {
  switch (input.action) {
    case "start":
      return start(input);
    case "request":
      return request(input);
    case "requests-together":
      return requestsTogether(input);
    case "arm":
      return arm(input);
    case "arm-cut":
      return armCut(input);
    case "run-until-cut":
      return runUntilCut(input);
    case "until-cut":
      return untilCut(input);
    case "write-loop":
      return writeLoop(input);
    case "write-loop-acknowledged":
      return workers.get(input.handle).acknowledged;
    case "events":
      return workers.get(input.handle).events;
    case "refusals":
      return workers.get(input.handle).refusals;
    case "terminate":
      return terminate(input);
    case "until-released":
      return untilReleased(input);
    case "lock-held":
      return lockHeld(input);
    case "remove-store":
      return removeStore(input);
    case "store-files":
      return storeFiles(input);
    case "file-bytes":
      return fileBytes(input);
    case "hold":
      return hold(input);
    case "release":
      return release(input);
    case "registry-read":
      return registryRead(input);
    case "registry-write":
      return registryWrite(input);
    default:
      throw new Error(`unknown action ${input.action}`);
  }
}
