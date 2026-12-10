// Page side of test/agent-driver-guest.ts: the journeys author a history-sourced project through the
// agent path (attach, agent.sock MCP `source_edit`) instead of writing files into the sandbox.
const PREFIX = "DRIVER:";

function withTimeout(promise, timeoutMs, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${what} timed out after ${timeoutMs} ms`)),
        timeoutMs,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

/** The lines of a byte stream, as the SDK's output streams yield them. */
async function* lines(stream) {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const bytes of stream) {
    pending += decoder.decode(bytes, { stream: true });
    for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n")) {
      yield pending.slice(0, end).replace(/\r$/u, "");
      pending = pending.slice(end + 1);
    }
  }
  pending += decoder.decode();
  if (pending.length > 0) yield pending;
}

/**
 * The SDK process interface this client reads (`stdin.write/close`, `stdout.lines()`,
 * `wait()`), over a browser runtime process (`RuntimeSupervisor.spawnDriver`: web streams and
 * `exited`). An SDK process passes through.
 */
function driverProcess(process) {
  if (typeof process.wait === "function") return process;
  const writer = process.stdin.getWriter();
  const encoder = new TextEncoder();
  return {
    stdin: { write: (text) => writer.write(encoder.encode(text)), close: () => writer.close() },
    stdout: { lines: () => lines(process.stdout) },
    stderr: { lines: () => lines(process.stderr) },
    wait: () =>
      process.exited.then((exit) => ({
        exitCode: exit.code ?? (exit.signal === null ? undefined : 128),
        ...exit,
      })),
  };
}

/** Spawn the supervisor's driver, wait until it is attached, and return a line-protocol client. */
export async function openAgentDriver(supervisor, { timeoutMs = 180_000 } = {}) {
  const process = driverProcess(await supervisor.spawnDriver());
  const pending = new Map();
  let stderr = "";
  let failure;
  let ready;
  const attached = new Promise((resolve, reject) => {
    ready = { resolve, reject };
  });
  attached.catch(() => {});
  const fail = (error) => {
    failure ??= error;
    ready.reject(failure);
    for (const waiter of pending.values()) waiter.reject(failure);
    pending.clear();
  };
  void (async () => {
    for await (const line of process.stderr.lines()) stderr = `${stderr}${line}\n`.slice(-16_384);
  })().catch(() => {});
  void (async () => {
    for await (const line of process.stdout.lines()) {
      if (!line.startsWith(PREFIX)) continue;
      const row = JSON.parse(line.slice(PREFIX.length));
      if (row.ready === true) {
        ready.resolve(row);
        continue;
      }
      const waiter = pending.get(row.id);
      if (waiter === undefined) continue;
      pending.delete(row.id);
      if (row.error !== undefined) waiter.reject(new Error(`agent driver: ${row.error}`));
      else waiter.resolve(row.result);
    }
  })().catch(fail);
  const exited = process.wait({ check: false }).then(
    (output) => {
      fail(new Error(`agent driver exited ${output.exitCode}: ${stderr}`));
      return output;
    },
    (error) => {
      fail(error);
      throw error;
    },
  );
  exited.catch(() => {});
  const attachment = await withTimeout(attached, timeoutMs, "agent driver attachment");
  let nextId = 1;
  const request = async (body, what) => {
    if (failure !== undefined) throw failure;
    const id = nextId++;
    const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    await process.stdin.write(`${JSON.stringify({ id, ...body })}\n`);
    // A request the driver cannot parse is answered without its id; do not wait forever.
    return withTimeout(result, timeoutMs, what).finally(() => pending.delete(id));
  };
  return {
    attachment,
    /** One `source_edit` batch of complete files; resolves with the tool's result payload. */
    write: (files) => request({ files }, "agent driver write"),
    /** Retry admission of the existing working draft, without reapplying source. */
    acceptDraft: () => request({ accept: true }, "agent driver accept draft"),
    /** The working draft's `source_list` payload. */
    list: () => request({ list: true }, "agent driver list"),
    /**
     * One other tool call (such as `dependency_add`); resolves with its payload. `parallel` runs it
     * beside the driver's queued requests; `invocation` names its invocation id, as a retry does.
     */
    call: (tool, args = {}, { parallel = false, invocation } = {}) =>
      request(
        {
          tool,
          arguments: args,
          ...(parallel ? { parallel: true } : {}),
          ...(invocation === undefined ? {} : { invocation }),
        },
        `agent driver ${tool}`,
      ),
    /** One streamed tool call (`spec`: `tool`, `arguments`, `intervalMs`, `chunkBytes`); its wall-clock times. */
    stream: (spec) => request({ stream: spec }, `agent driver stream ${spec.tool}`),
    /** `{mtimeMs,size}` or null for each project-relative path, in the runtime's file system. */
    stat: (paths) => request({ stat: paths }, "agent driver stat"),
    /** `{text}` of one project-relative path, in the runtime's file system. */
    file: (path) => request({ file: path }, "agent driver file"),
    /** Each way to change one project-relative path, and the error code it met. */
    mutate: (path) => request({ mutate: path }, "agent driver mutate"),
    /** `{connected: true}` once a connection to the runtime channel `address` opened. */
    connect: (address) => request({ connect: address }, "agent driver connect"),
    /** The database cleanup status, as `karst cleanup` reads it. */
    cleanupStatus: () => request({ cleanup: true }, "agent driver cleanup status"),
    /** Confirm a held operation as `karst confirm` does; `renames` answers rename questions. */
    confirm: (operationId, renames) =>
      request(
        { confirm: operationId, ...(renames === undefined ? {} : { renames }) },
        "agent driver confirm",
      ),
    /** End stdin; the driver detaches and must exit 0. */
    async close() {
      await process.stdin.close();
      const output = await withTimeout(exited, timeoutMs, "agent driver detach");
      if (output.exitCode !== 0)
        throw new Error(`agent driver exited ${output.exitCode}: ${stderr}`);
    },
  };
}
