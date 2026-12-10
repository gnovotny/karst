import { testApplicationDatabasePortForClient } from "./fixtures/application-database-port.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { ServerHost } from "../src/host.js";
import {
  PLATFORM_MOUNT_CLASSIFICATION,
  PLATFORM_MOUNT_PATHS,
  classifyAnonymousRequest,
  validateAnonymousPerimeterConfig,
  type AnonymousRequestDescriptor,
  type AnonymousServingDescriptor,
  type PlatformMount,
} from "../src/local-anonymous-perimeter.js";
import {
  ANONYMOUS_ORIGIN_TABLE,
  ANONYMOUS_ROSTER_TABLE,
} from "./fixtures/anonymous-perimeter/index.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";

const PROFILE_RESULT = validateAnonymousPerimeterConfig({
  localAppId: "local-app:classifier",
  bindAddress: "127.0.0.1",
  advertisedBaseUrl: "http://127.0.0.1:8393",
  origin: "http://127.0.0.1:8393",
  cors: { kind: "none" },
  zeroVehicle: "none",
});
if ("refusal" in PROFILE_RESULT) throw new Error("classifier profile refused");
const PROFILE = PROFILE_RESULT.ok;

function mountFor(row: (typeof ANONYMOUS_ROSTER_TABLE)[number]): PlatformMount {
  switch (row.id) {
    case "health-pending":
      return "health";
    case "storage":
      return "storage";
    case "server-operation":
      return "operation-ingress";
    case "platform-query":
      return "query-ingress";
    case "platform-pin-policy":
      return "pin-policy";
    case "active-initial-html":
    case "active-declared-static-asset":
      return "asset";
    default:
      return "artifact-route";
  }
}

describe("anonymous perimeter closed classifier", () => {
  it("classifies every golden roster row through production descriptors", () => {
    for (const row of ANONYMOUS_ROSTER_TABLE) {
      if (row.expected.classification === "pending") {
        expect(row.kind, row.id).toBe("mount");
        expect(PLATFORM_MOUNT_CLASSIFICATION[mountFor(row)], row.id).toEqual({
          kind: "deferred",
        });
        continue;
      }
      const mount = mountFor(row);
      const path = row.route.replace(/^\/+/, "");
      const request: AnonymousRequestDescriptor = {
        method: path === "" ? "GET" : "POST",
        path,
        headers: {
          host: "127.0.0.1:8393",
          origin: "http://127.0.0.1:8393",
        },
        mount,
      };
      const state =
        row.serving === "inactive"
          ? "inactive"
          : row.serving === "not-declared"
            ? "not-declared"
            : "active";
      const serving: AnonymousServingDescriptor = {
        state,
        ...(mount === "asset" ? { assetDeclared: state === "active" } : {}),
        ...(mount === "artifact-route" && state === "active" ? { route: {} } : {}),
        ...(row.expected.classification === "operator-perimeter" ||
        row.expected.classification === "mount-perimeter"
          ? { authorization: "denied" as const }
          : {}),
      };
      const actual = classifyAnonymousRequest(PROFILE, request, serving);
      if (row.expected.classification === "anonymous-admit") {
        expect(actual, row.id).toEqual({
          admit: true,
          surface: row.expected.surface,
        });
      } else {
        expect(actual, row.id).toMatchObject({
          refuse: true,
          cause: {
            code: row.expected.recordOnlyCause.code,
            repair: {
              params: {
                phase: row.expected.recordOnlyCause.phase,
                reason: row.expected.recordOnlyCause.reason,
              },
            },
          },
        });
      }
    }
  });

  it("covers every declared dispatch mount with one classification", () => {
    expect(Object.keys(PLATFORM_MOUNT_CLASSIFICATION).sort()).toEqual(
      Object.keys(PLATFORM_MOUNT_PATHS).sort(),
    );
    expect(Object.keys(PLATFORM_MOUNT_CLASSIFICATION)).toHaveLength(8);

    const exhaustive: Record<PlatformMount, (typeof PLATFORM_MOUNT_CLASSIFICATION)[PlatformMount]> =
      PLATFORM_MOUNT_CLASSIFICATION;
    expect(exhaustive["operation-ingress"]).toEqual({
      kind: "anonymous-admit",
      surface: "operation",
    });
    expect(exhaustive["query-ingress"]).toEqual({
      kind: "anonymous-admit",
      surface: "query",
    });
    expect(exhaustive["http-entry"]).toEqual({ kind: "anonymous-admit", surface: "http-entry" });
  });

  it("admits a matched HTTP entry and still enforces Host and Origin", () => {
    const request = (origin: string): AnonymousRequestDescriptor => ({
      method: "DELETE",
      path: "api/users/1",
      mount: "http-entry",
      headers: { host: "127.0.0.1:8393", origin },
    });
    expect(
      classifyAnonymousRequest(PROFILE, request("http://127.0.0.1:8393"), { state: "active" }),
    ).toEqual({ admit: true, surface: "http-entry" });
    expect(
      classifyAnonymousRequest(PROFILE, request("http://evil.example"), { state: "active" }),
    ).toMatchObject({ refuse: true });
  });

  it("passes every representative non-tail origin row", () => {
    for (const row of ANONYMOUS_ORIGIN_TABLE) {
      if ("tail" in row) continue;
      const actual = classifyAnonymousRequest(
        PROFILE,
        {
          method: row.request.method,
          path: row.request.path.replace(/^\/+/, ""),
          headers: row.request.headers,
          mount: "asset",
        },
        { state: "active", assetDeclared: true },
      );
      if (row.expected.kind === "admit") {
        expect(actual, row.id).toEqual({
          admit: true,
          surface: row.expected.surface,
        });
      } else {
        expect(actual, row.id).toMatchObject({
          refuse: true,
          cause: {
            code: row.expected.recordOnlyCause.code,
            carrier: row.expected.recordOnlyCause.carrier,
            repair: {
              params: {
                phase: row.expected.recordOnlyCause.phase,
              },
            },
          },
        });
      }
    }
  });

  it("pins /_server profile-absent posture as unchanged anonymous admission", async () => {
    const root = await mkdtemp(join(tmpdir(), "anonymous-invocation-profile-absent-"));
    const artifact: VersionArtifact = {
      v: "anonymous-invocation-profile-absent-v1",
      tenantId: "anonymous-invocation-profile-absent",
      emitterAbi: TEST_EMITTER_ABI,
      routes: [],
      residue: [],
      nfProto: new Uint8Array(),
    };
    await new FsArtifactStore(root).publish(artifact);
    let invocations = 0;
    const requests: unknown[] = [];
    const host = new ServerHost({
      tenantId: "anonymous-invocation-profile-absent",
      artifactRoot: root,
      port: 0,
      pg: {
        host: "127.0.0.1",
        port: 5432,
        user: "test",
        password: "test",
        database: "test",
      },
      authToken: "operator-bearer",
      budgets: {
        allocPerRequest: 0,
        residueDeadlineMs: 2_000,
      },
      applicationDatabasePort: testApplicationDatabasePortForClient({
        query: async () => ({ rows: [] }),
      }),
      operationInvocation: {
        invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
        owns() {
          return true;
        },
        async invoke(request) {
          invocations += 1;
          requests.push(request);
          return {
            ok: true,
            value: {
              invocationId: "invocation:profile-absent",
              outcome: {
                kind: "succeeded",
                encodedResult: "null",
                result: null,
              },
            },
          };
        },
      },
    });
    try {
      await host.listen();
      await host.activate(artifact.v);
      const serverReferenceId = "server-ref";
      const response = await fetch(
        `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(serverReferenceId)}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-server-function-format": "8",
            "x-server-function-instance": "ignored-instance",
          },
          body: "[]",
        },
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toBeNull();
      expect(response.headers.get("x-server-function-format")).toBe("8");
      expect(response.headers.get("x-karst-invocation-id")).toBe("invocation:profile-absent");
      expect(requests).toEqual([
        {
          serverReferenceId,
          transport: "operation",
          args: [],
        },
      ]);
      expect(invocations).toBe(1);
    } finally {
      await host.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
