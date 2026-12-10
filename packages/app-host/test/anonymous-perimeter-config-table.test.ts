import { describe, expect, it } from "vitest";

import { validateAnonymousPerimeterConfig } from "../src/local-anonymous-perimeter.js";
import { ANONYMOUS_CONFIG_TABLE } from "./fixtures/anonymous-perimeter/index.js";

describe("anonymous perimeter config conformance", () => {
  it("accepts the representative loopback coordinates with the exact product shape", () => {
    for (const row of ANONYMOUS_CONFIG_TABLE.filter(
      (fixture) => fixture.expected.kind === "accept",
    )) {
      const result = validateAnonymousPerimeterConfig(row.input);
      expect(result, row.id).not.toHaveProperty("refusal");
      expect(result, row.id).toHaveProperty("ok");
      if (!("ok" in result)) continue;
      expect(result.ok, row.id).toMatchObject({
        localAppId: row.input.localAppId,
        bindAddress: row.input.bindAddress,
        advertisedBaseUrl: row.input.advertisedBaseUrl,
        advertisedOrigin: row.input.origin,
        cors: "none",
        zeroVehicle: "none",
      });
      expect(Object.keys(result), row.id).toEqual(["ok"]);
    }
  });

  it("refuses the representative widening cases with KST_LOCAL_PERIMETER_NOT_LOOPBACK", () => {
    for (const row of ANONYMOUS_CONFIG_TABLE) {
      if (row.expected.kind !== "refuse" || "tail" in row) continue;
      const result = validateAnonymousPerimeterConfig(row.input);
      expect(result, row.id).not.toHaveProperty("ok");
      expect(result, row.id).toMatchObject({
        refusal: {
          code: row.expected.code,
          repair: { params: { field: row.expected.field } },
        },
      });
    }
  });

  it("does not echo advertised URL credentials in KST_LOCAL_PERIMETER_NOT_LOOPBACK", () => {
    const row = ANONYMOUS_CONFIG_TABLE.find(
      (fixture) => fixture.id === "credential-bearing-advertised-url",
    );
    if (row === undefined) throw new Error("credential fixture is missing");

    const serialized = JSON.stringify(validateAnonymousPerimeterConfig(row.input));
    expect(serialized).not.toContain("SuperSecret42!");
    expect(serialized).toContain('"code":"KST_LOCAL_PERIMETER_NOT_LOOPBACK"');
    expect(serialized).toContain('"field":"advertisedBaseUrl"');
    expect(serialized).toContain('"actual":"http://127.0.0.1:8393"');
  });

  it("refuses and does not retain a path-bearing advertised origin", () => {
    const result = validateAnonymousPerimeterConfig({
      localAppId: "local-app:fixture",
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: "http://127.0.0.1:8393/secret-token-in-path",
      origin: "http://127.0.0.1:8393",
      cors: { kind: "none" },
      zeroVehicle: "none",
    });
    expect(result).toMatchObject({
      refusal: {
        code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
        repair: { params: { field: "advertisedBaseUrl" } },
      },
    });
    expect(JSON.stringify(result)).not.toContain("secret-token-in-path");
  });

  it("turns throwing field getters into field-specific KST_LOCAL_PERIMETER_NOT_LOOPBACK refusals", () => {
    const base = {
      localAppId: "local-app:fixture",
      bindAddress: "127.0.0.1",
      advertisedBaseUrl: "http://127.0.0.1:8393",
      origin: "http://127.0.0.1:8393",
      cors: { kind: "none" },
      zeroVehicle: "none",
    };
    const throwingCors = new Proxy(
      {},
      {
        get(_target, property) {
          if (property === "kind") throw new Error("proxy-cors");
          return undefined;
        },
      },
    );

    expect(validateAnonymousPerimeterConfig({ ...base, cors: throwingCors })).toEqual({
      refusal: {
        code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
        fault: "system",
        message: "anonymous perimeter configuration refused",
        repair: {
          id: "use-loopback-profile",
          params: { field: "cors", actual: "[unreadable]" },
        },
      },
    });

    for (const [property, field] of [
      ["localAppId", "localAppId"],
      ["bindAddress", "bindAddress"],
      ["advertisedBaseUrl", "advertisedBaseUrl"],
      ["origin", "origin"],
      ["cors", "cors"],
      ["zeroVehicle", "zeroVehicle"],
    ] as const) {
      const input = new Proxy(base, {
        get(target, candidate, receiver) {
          if (candidate === property) throw new Error(`proxy-${property}`);
          return Reflect.get(target, candidate, receiver);
        },
      });
      expect(validateAnonymousPerimeterConfig(input), property).toMatchObject({
        refusal: {
          code: "KST_LOCAL_PERIMETER_NOT_LOOPBACK",
          repair: {
            params: { field, actual: "[unreadable]" },
          },
        },
      });
    }
  });
});
