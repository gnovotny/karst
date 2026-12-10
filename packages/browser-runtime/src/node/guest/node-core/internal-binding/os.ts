// `internalBinding('os')`: the export surface of Node's `src/node_os.cc`, which Node's own
// `lib/os.js` runs over. A browser has no host, account or scheduler to report, so the answers
// are fixed stand-ins. A `ctx` argument is Node's error out-parameter; nothing here fails, so it
// is never written.
import { layerRefusal } from "../../layer-refusal";
import { freeMemory, totalMemory } from "../../builtins/memory";

function parallelism(): number {
  const count = globalThis.navigator?.hardwareConcurrency;
  return typeof count === "number" && count > 0 ? count : 1;
}

/** `$HOME`, as libuv's `uv_os_homedir` reads it first; the passwd fallback is `/`. */
function homeDirectory(): string {
  return process.env.HOME || "/";
}

export default {
  getHostname: (_ctx?: object) => "karst",
  getLoadAvg(out: Float64Array): void {
    out.fill(0);
  },
  getUptime: (_ctx?: object) => performance.now() / 1000,
  getTotalMem: totalMemory,
  getFreeMem: freeMemory,
  /** Flat, seven per CPU: model, speed (nonzero: a divisor in work-per-time estimates), five times. */
  getCPUs(): (string | number)[] {
    const data: (string | number)[] = [];
    for (let i = parallelism(); i > 0; i--) data.push("unknown", 2400, 0, 0, 0, 0, 0);
    return data;
  },
  /** Flat, seven per address; there are none. */
  getInterfaceAddresses: (_ctx?: object): unknown[] => [],
  getHomeDirectory: (_ctx?: object) => homeDirectory(),
  getUserInfo: (_options: unknown, _ctx?: object) => ({
    uid: -1,
    gid: -1,
    username: "karst",
    homedir: homeDirectory(),
    shell: null,
  }),
  setPriority(): never {
    throw layerRefusal("member-unavailable", "os.setPriority");
  },
  getPriority(): never {
    throw layerRefusal("member-unavailable", "os.getPriority");
  },
  getAvailableParallelism: parallelism,
  /** `[sysname, version, release, machine]`. */
  getOSInformation: (_ctx?: object) => ["Linux", "", "0.0.0", "wasm"],
  isBigEndian: false,
};
