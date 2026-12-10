/**
 * Program gate page (test-only). The harness bundles this file for one Chrome
 * page. It boots the application through the served library's real
 * `bootClientRevision` (the compiled cold module and its store registry), then
 * mounts each program successor message through production code:
 * `mountProgramClient` with the library's `installedClientImagePort`.
 *
 * Application values are read through `installedClientImagePort.resolveExport`,
 * the resolver the program client binding itself uses. Nothing resolves a module through a
 * page global. The page's one global is the Playwright driver handle the
 * harness calls through `page.evaluate`.
 */
import type { ClientInterpreterFailure } from "@karst/client-runtime/shared-client-adapter";
import type {
  ProgramClientCrossHostCall,
  ProgramClientImagePort,
} from "@karst/client-runtime/program-client-binding";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";

function refuse(detail: string): never {
  throw new Error(`program-gate: ${detail}`);
}

export interface GateMountSpec {
  /** Host id: the application's `ProgramHost id` renders `#mount-<id>` and records its owner. */
  readonly id: string;
  /** Client entry component name; the program's default entry when absent. */
  readonly entry?: string;
  /** Bind the recording cross-host dispatch port. */
  readonly dispatch?: boolean;
  /** Render under the host's recorded owner (default true); false mounts at a fresh root. */
  readonly owner?: boolean;
  /** Follow every patch successor; absent, the mount stops at a reveal. */
  readonly rebind?: boolean;
  /** Base64 successor message bytes, one fresh activation per mount. */
  readonly messageBase64: string;
}

export interface GateBootConfig {
  readonly manifest: Record<string, unknown>;
  readonly programPath: string;
  readonly hostModule: string;
  readonly mounts: readonly GateMountSpec[];
}

/** A reported instance stop, as plain data. */
export interface GateFailure {
  readonly code: string;
  readonly reason: string;
  readonly params: unknown;
  readonly cause: {
    readonly name: unknown;
    readonly code: unknown;
    readonly message: unknown;
  } | null;
}

export type GateThrown =
  | { readonly ok: unknown }
  | { readonly threw: { name: unknown; code: unknown; message: unknown } };

export interface GatePageApi {
  appValue(modulePath: string, name: string): unknown;
  callApp(modulePath: string, name: string, args: readonly unknown[]): unknown;
  failures(id: string): readonly GateFailure[];
  dispose(id: string): void;
  activation(id: string): string;
  /** Apply and commit an application patch through the served library's boot. */
  patch(
    manifest: Record<string, unknown>,
  ): Promise<{ readonly atSignal: readonly Record<string, string>[] }>;
  /** Mount one more message after boot (for instance against a successor image). */
  mount(spec: GateMountSpec): Promise<void>;
  dispatched(): readonly ProgramClientCrossHostCall[];
  settleDispatch(value: unknown): number;
  installedImageId(): string | null;
  /** Keep a delegated handler of `selector` in `#mount-<id>` for a later direct call. */
  captureHandler(id: string, selector: string): string;
  callCaptured(): GateThrown;
  reports(): readonly unknown[];
}

function failureData(failure: ClientInterpreterFailure): GateFailure {
  const cause = failure.cause as
    | { name?: unknown; code?: unknown; message?: unknown }
    | null
    | undefined;
  const repair = failure.diagnostic.repair as { readonly params?: unknown };
  return {
    code: failure.diagnostic.code,
    reason: failure.diagnostic.reason,
    params: repair.params,
    cause:
      cause === null || cause === undefined || typeof cause !== "object"
        ? null
        : { name: cause.name, code: cause.code, message: cause.message },
  };
}

const bytesOf = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

interface MountRecord {
  readonly activationId: string;
  readonly dispose: () => void;
  readonly failures: GateFailure[];
  disposed: boolean;
}

export async function bootGate(config: GateBootConfig): Promise<GatePageApi> {
  const libraryUrl = (config.manifest.library as readonly { url: string }[])[0]!.url;
  const lib = (await import(/* @vite-ignore */ libraryUrl)) as Record<string, unknown> & {
    bootClientRevision: ((m: unknown, ports: unknown) => Promise<{ dispose?: () => void }>) & {
      applyPatch(m: unknown, ports: unknown): Promise<{ commit(): void; abort(): void }>;
    };
    installedClientImagePort: ProgramClientImagePort;
  };
  const port =
    lib.installedClientImagePort ??
    refuse("the served library exports no installedClientImagePort");
  const reports: unknown[] = [];
  const importModule = (url: string) => import(/* @vite-ignore */ url);
  const refusal = () =>
    Promise.resolve({
      ok: false,
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      fault: "system",
      message: "gate",
      repair: { id: "retry-after", params: {} },
    });
  const ports = {
    mount: document.querySelector("#root"),
    importModule,
    moduleBroker: {
      importServed: (ref: { url: string }) => importModule(ref.url),
      importAuthored: async () => {
        throw new Error("unexpected authored import");
      },
    },
    invocation: { accept: refusal, acceptServerReference: refusal },
    report: (diagnostic: unknown) => {
      reports.push(diagnostic);
    },
  };
  await lib.bootClientRevision(config.manifest, ports);

  const resolve = (modulePath: string, name: string): unknown => {
    const installed = port.current() ?? refuse("no client image is exactly installed");
    const resolution = port.resolveExport(installed.installation, modulePath, name);
    if (resolution.status === "entry") return resolution.value;
    if (resolution.status === "scope") return resolution.read();
    return refuse(`${modulePath}#${name}: ${resolution.status}`);
  };

  const calls: ProgramClientCrossHostCall[] = [];
  const waiting: ((value: unknown) => void)[] = [];
  const dispatch = {
    dispatch: (call: ProgramClientCrossHostCall) => {
      calls.push(call);
      return new Promise<unknown>((settle) => {
        waiting.push(settle);
      });
    },
  };

  const mounts = new Map<string, MountRecord>();
  const mountOne = async (spec: GateMountSpec): Promise<void> => {
    const container =
      document.getElementById(`mount-${spec.id}`) ?? refuse(`no container for ${spec.id}`);
    const hosts = resolve(config.hostModule, "hosts") as Record<string, unknown>;
    const owner =
      spec.owner === false ? undefined : (hosts[spec.id] ?? refuse(`no host owner for ${spec.id}`));
    const failures: GateFailure[] = [];
    const bytes = bytesOf(spec.messageBase64);
    const entryId =
      spec.entry === undefined ? undefined : `client:${config.programPath}#${spec.entry}`;
    const onFailure = (failure: ClientInterpreterFailure) => {
      failures.push(failureData(failure));
    };
    const mounted = await mountProgramClient(bytes, {
      image: port,
      container,
      ...(owner === undefined ? {} : { owner }),
      ...(entryId === undefined ? {} : { entryId }),
      ...(spec.dispatch === true ? { dispatch } : {}),
      ...(spec.rebind === true ? { qualifiedFor: () => true } : {}),
      onFailure,
    });
    if (!mounted.ok) {
      const cause =
        mounted.cause instanceof Error
          ? ` (cause: ${mounted.cause.stack ?? mounted.cause.message})`
          : "";
      refuse(`mount ${spec.id} refused: ${JSON.stringify(mounted.diagnostics)}${cause}`);
    }
    mounts.set(spec.id, {
      activationId: mounted.mount.activationId,
      dispose: mounted.mount.dispose,
      failures,
      disposed: false,
    });
  };
  for (const spec of config.mounts) await mountOne(spec);

  const record = (id: string): MountRecord => mounts.get(id) ?? refuse(`unknown mount ${id}`);
  let captured: unknown;
  return {
    appValue: (modulePath, name) => resolve(modulePath, name),
    callApp: (modulePath, name, args) => {
      const fn = resolve(modulePath, name);
      if (typeof fn !== "function") refuse(`${modulePath}#${name} is not a function`);
      return (fn as (...values: unknown[]) => unknown)(...args);
    },
    failures: (id) => [...record(id).failures],
    dispose: (id) => {
      const mount = record(id);
      if (mount.disposed) refuse(`mount ${id} is already disposed`);
      mount.disposed = true;
      mount.dispose();
    },
    activation: (id) => record(id).activationId,
    patch: async (manifest) => {
      const installed = port.current() ?? refuse("no client image is installed before the patch");
      const atSignal: Record<string, string>[] = [];
      // Registered after every mount's binding, so it runs after they disposed, before the reveal.
      port.onSuperseded(installed.installation, () => {
        const snapshot: Record<string, string> = {};
        for (const element of document.querySelectorAll("[id^=mount-]"))
          snapshot[element.id] = element.innerHTML;
        atSignal.push(snapshot);
      });
      const handle = await lib.bootClientRevision.applyPatch(manifest, ports);
      handle.commit();
      return { atSignal };
    },
    mount: mountOne,
    dispatched: () => calls.map((call) => ({ ...call, args: [...call.args] })),
    settleDispatch: (value) => {
      const settled = waiting.splice(0);
      for (const settle of settled) settle(value);
      return settled.length;
    },
    installedImageId: () => port.current()?.releaseImageId ?? null,
    captureHandler: (id, selector) => {
      const element = document.querySelector(`#mount-${id} ${selector}`) as unknown as Record<
        string,
        unknown
      > | null;
      if (element === null) refuse(`no ${selector} in ${id}`);
      const key = Object.keys(element).find((name) => name.endsWith("$$click"));
      captured = key === undefined ? undefined : element[key];
      return typeof captured;
    },
    callCaptured: () => {
      try {
        return { ok: (captured as () => unknown)() };
      } catch (error) {
        const e = error as { name?: unknown; code?: unknown; message?: unknown };
        return { threw: { name: e.name, code: e.code, message: e.message } };
      }
    },
    reports: () => [...reports],
  };
}
