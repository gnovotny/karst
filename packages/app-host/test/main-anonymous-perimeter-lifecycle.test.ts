import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  parseBrowserRuntimeBootConfig,
  type BrowserRuntimeProfile,
} from "@karst/os/browser-profile";
import type { HostConfig } from "../src/host.js";
import { MemorySigningKeyStore } from "../src/storage/signing-key.js";
import { IMAGE_POINTER_KEY } from "../src/artifact-store.js";
import { verifyProductionHostBootEnvelope } from "../src/production-host-boot.js";
import {
  signedProductionHostBootEnvelope,
  TEST_PRODUCTION_HOST_PUBLICATION,
  TEST_PRODUCTION_HOST_VERIFICATION_KEY,
} from "./production-host-boot-fixture.js";

const state = vi.hoisted(() => ({
  pools: [] as Array<{
    readonly max: number | undefined;
    ended: boolean;
    readonly sql: string[];
  }>,
  active: null as string | null,
  failAnonymousDdl: false,
  missingAnonymousConstraints: false,
  activationFails: false,
  hostCloses: 0,
  browserProfile: undefined as BrowserRuntimeProfile | undefined,
  bundlerProfiles: [] as BrowserRuntimeProfile[],
  hostConfigs: [] as HostConfig[],
  events: [] as string[],
  activeReadFails: false,
  pinCheckFails: false,
  bundlerAcquireFails: false,
  bundlerCloseFails: false,
}));

vi.mock("@karst/os/browser-profile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@karst/os/browser-profile")>()),
  readValidatedBrowserRuntimeProfile: () => state.browserProfile,
}));

vi.mock("@karst/browser-runtime/providers", () => ({
  checkBrowserBundlerPin(profile: BrowserRuntimeProfile) {
    state.events.push("bundler:pin-check");
    if (profile !== state.browserProfile) throw new Error("unexpected browser profile");
    if (state.pinCheckFails) throw new TypeError("browser provider esbuild-wasm differs");
  },
  async createBrowserBundlerProvider(profile: BrowserRuntimeProfile) {
    state.bundlerProfiles.push(profile);
    state.events.push("bundler:acquire");
    if (state.bundlerAcquireFails) throw new Error("bundler initialization failed");
    return {
      bundlerProvider: { build: browserBuild },
      close() {
        state.events.push("bundler:close");
        if (state.bundlerCloseFails) throw new Error("bundler close failed");
      },
    };
  },
  browserClassScannerProviderFor() {
    throw new Error("host must not initialize Oxide");
  },
  browserCssTransformProviderFor() {
    throw new Error("host must not initialize lightningcss");
  },
}));

vi.mock("pg", () => ({
  Pool: class {
    readonly entry: (typeof state.pools)[number];

    constructor(options: { max?: number }) {
      this.entry = {
        max: options.max,
        ended: false,
        sql: [],
      };
      state.pools.push(this.entry);
    }

    async query(text: string): Promise<{
      rows: Array<{
        constraintName: string;
        constraintDefinition: string;
      }>;
    }> {
      this.entry.sql.push(text);
      if (state.failAnonymousDdl && text.includes("karst.anonymous_perimeter_records")) {
        throw new Error("anonymous record store unavailable");
      }
      if (text.includes("from pg_constraint")) {
        return {
          rows: state.missingAnonymousConstraints
            ? []
            : [
                {
                  constraintName: "anonymous_perimeter_records_one_payload",
                  constraintDefinition: "CHECK ((num_nonnulls(cause, context) = 1))",
                },
                {
                  constraintName: "anonymous_perimeter_context_has_version",
                  constraintDefinition: "CHECK (((context IS NULL) OR (v IS NOT NULL)))",
                },
              ],
        };
      }
      return { rows: [] };
    }

    async end(): Promise<void> {
      this.entry.ended = true;
    }
  },
}));

vi.mock("../src/artifact-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/artifact-store.js")>()),
  FsArtifactStore: class {
    async getActive(): Promise<string | null> {
      if (state.activeReadFails) throw new Error("ACTIVE unavailable");
      return state.active;
    }

    async getImage(tenantId: string, v: string) {
      return {
        artifact: { tenantId, v },
        releaseImageId: TEST_PRODUCTION_HOST_PUBLICATION.releaseImageId,
      };
    }
  },
}));

vi.mock("../src/shape-activation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/shape-activation.js")>()),
  preflightProductionProjectShapeActivation: async () => undefined,
  runProductionProjectShapeLifecycle: async () => undefined,
}));

vi.mock("../src/host.js", () => ({
  ServerHost: class {
    constructor(config: HostConfig) {
      state.hostConfigs.push(config);
      state.events.push("host:construct");
    }

    operationServingAuthority() {
      return {
        pin() {
          throw new Error("lifecycle test does not pin");
        },
        onRetire() {},
      };
    }

    anonymousSessionIncarnation() {
      return {
        sessionId: "session:anonymous-lifecycle",
        incarnation: 1,
      };
    }

    async listen(): Promise<void> {}

    async admit(): Promise<void> {}

    async admitVerifiedRuntimeSuccessor(): Promise<void> {}

    async activateAdmitted(): Promise<void> {
      if (state.activationFails) {
        throw new Error("activation failed");
      }
    }

    async close(): Promise<void> {
      state.hostCloses += 1;
      state.events.push("host:close");
    }
  },
}));

import { configFromEnv, main } from "../src/main.js";

const browserBuild = vi.fn<(typeof import("esbuild"))["build"]>();
const BROWSER_PROFILE = parseBrowserRuntimeBootConfig(
  {
    version: "a".repeat(64),
    packs: [],
    pins: {
      npm: {
        "@tailwindcss/oxide-wasm32-wasi": { version: "1", integrity: "sha256-AA==" },
        "lightningcss-wasm": { version: "1", integrity: "sha256-AA==" },
        "esbuild-wasm": { version: "1", integrity: "sha256-AA==" },
        "@sqlite.org/sqlite-wasm": { version: "1", integrity: "sha256-AA==" },
      },
    },
    authority: {
      profile: "browser-runtime",
      substitutes: {
        oxide: "@tailwindcss/oxide-wasm32-wasi",
        lightningcss: "lightningcss-wasm",
        esbuild: "esbuild-wasm",
        sqlite: "@sqlite.org/sqlite-wasm",
      },
      timeouts: { readinessMs: 1_000, probeMs: 1_000 },
      executableExclusions: [],
    },
  },
  "/runtime/boot.json",
  "a".repeat(64),
);

const ENV = {
  DATABASE_URL: "postgres://test:test@127.0.0.1:5432/test",
  TENANT_ID: "anonymous-lifecycle",
  SERVER_HOST_AUTH_TOKEN: "operator-bearer",
  ANONYMOUS_PERIMETER_ENABLED: "1",
  ANONYMOUS_LOCAL_APP_ID: "local-app:anonymous-lifecycle",
  ANONYMOUS_ADVERTISED_BASE_URL: "http://127.0.0.1:8393/",
  ANONYMOUS_BIND_ADDRESS: "127.0.0.1",
} satisfies NodeJS.ProcessEnv;

describe("anonymous perimeter pool lifecycle", () => {
  beforeEach(() => {
    state.pools.length = 0;
    state.active = null;
    state.failAnonymousDdl = false;
    state.missingAnonymousConstraints = false;
    state.activationFails = false;
    state.hostCloses = 0;
    state.browserProfile = undefined;
    state.bundlerProfiles.length = 0;
    state.hostConfigs.length = 0;
    state.events.length = 0;
    state.activeReadFails = false;
    state.pinCheckFails = false;
    state.bundlerAcquireFails = false;
    state.bundlerCloseFails = false;
    browserBuild.mockReset();
  });

  it("owns the sink pool through boot and ends it on normal shutdown", async () => {
    const cfg = configFromEnv(ENV);
    expect(state.pools).toHaveLength(1);
    expect(state.pools[0]).toMatchObject({ max: 2, ended: false });

    const started = await main(cfg);
    expect(state.pools).toHaveLength(4);
    expect(state.pools[1]).toMatchObject({ max: 8, ended: false });
    expect(state.pools[2]).toMatchObject({ max: 1, ended: true });
    expect(state.pools[3]).toMatchObject({ max: 8, ended: false });
    expect(
      state.pools[2]!.sql.some((sql) => sql.includes("karst.anonymous_perimeter_records")),
    ).toBe(true);
    expect(state.pools[0]!.ended).toBe(false);

    await started.shutdown();
    expect(state.hostCloses).toBe(1);
    expect(state.pools[0]!.ended).toBe(true);
    expect(state.pools[1]!.ended).toBe(true);
    expect(state.pools[2]!.ended).toBe(true);
    expect(state.pools[3]!.ended).toBe(true);
  });

  it("refuses boot and closes both pools when the record store DDL is unreachable", async () => {
    state.failAnonymousDdl = true;
    const cfg = configFromEnv(ENV);

    await expect(main(cfg)).rejects.toMatchObject({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "route-separation",
          reason: "record-sink-failed",
        },
      },
    });
    expect(state.pools).toHaveLength(3);
    expect(state.pools.map((pool) => pool.ended)).toEqual([true, true, true]);
    expect(state.hostCloses).toBe(0);
  });

  it("refuses boot and closes both pools when the named record constraints are absent", async () => {
    state.missingAnonymousConstraints = true;
    const cfg = configFromEnv(ENV);

    await expect(main(cfg)).rejects.toMatchObject({
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "route-separation",
          reason: "record-sink-failed",
        },
      },
    });
    expect(state.pools).toHaveLength(3);
    expect(state.pools.map((pool) => pool.ended)).toEqual([true, true, true]);
    expect(state.hostCloses).toBe(0);
  });

  it("ends the sink pool on the failed-activation shutdown path", async () => {
    state.active = "b3:active";
    state.activationFails = true;
    state.browserProfile = BROWSER_PROFILE;
    const root = await mkdtemp(join(tmpdir(), "anonymous-activation-cleanup-"));
    const cfg = { ...configFromEnv(ENV), artifactRoot: root };
    const versionRoot = join(root, cfg.tenantId, state.active);
    await mkdir(versionRoot, { recursive: true });
    await writeFile(
      join(versionRoot, "publication.json"),
      JSON.stringify({
        revision: 4,
        versionId: state.active,
        ...TEST_PRODUCTION_HOST_PUBLICATION,
      }),
    );
    await writeFile(
      join(versionRoot, IMAGE_POINTER_KEY),
      TEST_PRODUCTION_HOST_PUBLICATION.releaseImageId,
    );
    const input = {
      tenantId: cfg.tenantId,
      moduleId: state.active,
      shapes: [],
      acceptedSelector: {
        head: {
          sessionId: "session-1",
          walEpoch: "epoch-1",
          seq: 1,
          projectId: "npr2_b3:00000000000000000000000000000001" as const,
        },
        acceptedRevisionId: "apr2_b3:00000000000000000000000000000001" as const,
        acceptedRecordId: "aprr3_b3:00000000000000000000000000000001" as const,
      },
    };
    try {
      await expect(
        main({
          ...cfg,
          projectShapeActivationProof: verifyProductionHostBootEnvelope(
            signedProductionHostBootEnvelope(input),
            TEST_PRODUCTION_HOST_VERIFICATION_KEY,
          ),
        }),
      ).rejects.toThrow("activation failed");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    expect(state.hostCloses).toBe(1);
    // No build ran, so no bundler was acquired or closed.
    expect(state.events).toEqual(["bundler:pin-check", "host:construct", "host:close"]);
    expect(state.pools[0]!.ended).toBe(true);
    expect(state.pools).toHaveLength(4);
    expect(state.pools[1]).toMatchObject({ max: 8, ended: true });
    expect(state.pools[2]).toMatchObject({ max: 1, ended: true });
    expect(state.pools[3]).toMatchObject({ max: 8, ended: true });
  });

  it("does not apply the anonymous table DDL for a profile-absent tenant", async () => {
    const cfg = configFromEnv({
      DATABASE_URL: ENV.DATABASE_URL,
      TENANT_ID: ENV.TENANT_ID,
      SERVER_HOST_AUTH_TOKEN: ENV.SERVER_HOST_AUTH_TOKEN,
    });
    const started = await main(cfg);
    expect(state.pools).toHaveLength(2);
    expect(
      state.pools[0]!.sql.some((sql) => sql.includes("karst.anonymous_perimeter_records")),
    ).toBe(false);
    await started.shutdown();
    expect(state.pools[0]).toMatchObject({ max: 8, ended: true });
    expect(state.pools[1]).toMatchObject({ max: 1, ended: true });
  });

  it("closes the listener and every owned pool when signing-key initialization fails", async () => {
    const authStore = new MemorySigningKeyStore();
    vi.spyOn(authStore, "allJwks").mockRejectedValue(new Error("signing store unavailable"));
    const cfg = {
      ...configFromEnv({
        DATABASE_URL: ENV.DATABASE_URL,
        TENANT_ID: ENV.TENANT_ID,
        SERVER_HOST_AUTH_TOKEN: ENV.SERVER_HOST_AUTH_TOKEN,
      }),
      storageSigning: {
        store: authStore,
        secret: "unit-test-fake-secret-do-not-use-0000",
      },
    };

    await expect(main(cfg)).rejects.toThrow("signing store unavailable");
    expect(state.hostCloses).toBe(1);
    expect(state.pools).toHaveLength(2);
    expect(state.pools.map((pool) => pool.ended)).toEqual([true, true]);
  });

  const BROWSER_BUILD_OPTIONS = { entryPoints: ["/m/entry.ts"], write: false };
  const browserBuildResult = (name: string) =>
    ({ errors: [], warnings: [], name }) as unknown as Awaited<ReturnType<typeof browserBuild>>;

  async function startBrowserHost() {
    state.browserProfile = BROWSER_PROFILE;
    const started = await main(configFromEnv({ ...ENV, ANONYMOUS_PERIMETER_ENABLED: "0" }));
    const config = state.hostConfigs.at(-1)!;
    return { started, build: config.bundlerProvider!.build, config };
  }

  it("boots the browser host without acquiring its bundler and closes none it never acquired", async () => {
    const { started, config } = await startBrowserHost();
    expect(config.contextMode).toBe("explicit-browser");
    // The executor copies the image's prebuilt runtime bundles from beside its boot config.
    expect(config.prebuiltRuntimeRoot).toBe("/runtime/module-runtime");
    expect(state.events).toEqual(["bundler:pin-check", "host:construct"]);
    await started.shutdown();
    expect(state.events).toEqual(["bundler:pin-check", "host:construct", "host:close"]);
    expect(state.pools.every((pool) => pool.ended)).toBe(true);
  });

  it("refuses boot on a wrong esbuild pin and reclaims every pool", async () => {
    state.browserProfile = BROWSER_PROFILE;
    state.pinCheckFails = true;
    await expect(main(configFromEnv(ENV))).rejects.toThrow("browser provider esbuild-wasm differs");
    expect(state.events).toEqual(["bundler:pin-check"]);
    expect(state.hostConfigs).toHaveLength(0);
    expect(state.pools.every((pool) => pool.ended)).toBe(true);
  });

  it("acquires the bundler once for concurrent first builds and closes it at shutdown", async () => {
    const { started, build } = await startBrowserHost();
    browserBuild.mockImplementation(async (options) =>
      browserBuildResult(String((options.entryPoints as string[])[0])),
    );
    const [first, second] = await Promise.all([
      build(BROWSER_BUILD_OPTIONS),
      build({ ...BROWSER_BUILD_OPTIONS, entryPoints: ["/m/other.ts"] }),
    ]);
    expect(first).toMatchObject({ name: "/m/entry.ts" });
    expect(second).toMatchObject({ name: "/m/other.ts" });
    await build(BROWSER_BUILD_OPTIONS);
    expect(state.bundlerProfiles).toEqual([BROWSER_PROFILE]);
    expect(browserBuild).toHaveBeenCalledTimes(3);
    expect(browserBuild).toHaveBeenCalledWith(BROWSER_BUILD_OPTIONS);
    await started.shutdown();
    expect(state.events.filter((event) => event.startsWith("bundler:"))).toEqual([
      "bundler:pin-check",
      "bundler:acquire",
      "bundler:close",
    ]);
    expect(state.events.slice(-2)).toEqual(["host:close", "bundler:close"]);
  });

  it("fails only the build whose acquire fails and retries the acquire on a later build", async () => {
    state.bundlerAcquireFails = true;
    const { started, build } = await startBrowserHost();
    await expect(build(BROWSER_BUILD_OPTIONS)).rejects.toThrow("bundler initialization failed");
    expect(browserBuild).not.toHaveBeenCalled();
    state.bundlerAcquireFails = false;
    browserBuild.mockResolvedValue(browserBuildResult("retried"));
    await expect(build(BROWSER_BUILD_OPTIONS)).resolves.toMatchObject({ name: "retried" });
    expect(state.bundlerProfiles).toEqual([BROWSER_PROFILE, BROWSER_PROFILE]);
    await started.shutdown();
    expect(state.events.filter((event) => event === "bundler:close")).toHaveLength(1);
  });

  it("refuses successful shutdown when the acquired browser bundler cannot close", async () => {
    const { started, build } = await startBrowserHost();
    browserBuild.mockResolvedValue(browserBuildResult("built"));
    await build(BROWSER_BUILD_OPTIONS);
    state.bundlerCloseFails = true;
    await expect(started.shutdown()).rejects.toThrow("bundler close failed");
    expect(state.events.slice(-2)).toEqual(["host:close", "bundler:close"]);
    expect(state.pools.every((pool) => pool.ended)).toBe(true);
  });
});
