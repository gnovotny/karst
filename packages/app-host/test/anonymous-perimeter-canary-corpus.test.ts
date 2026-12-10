import { describe, expect, it } from "vitest";

import { scanAnonymousSurface } from "../src/local-anonymous-perimeter.js";
import { ANONYMOUS_CANARY_CORPUS } from "./fixtures/anonymous-perimeter/index.js";

describe("anonymous perimeter canary conformance", () => {
  it("refuses every synthetic canary on every anonymous surface", () => {
    for (const row of ANONYMOUS_CANARY_CORPUS) {
      const result =
        row.payload.kind === "headers"
          ? scanAnonymousSurface({ headers: row.payload.value })
          : row.surface === "header"
            ? (() => {
                throw new Error(`${row.id}: byte payload cannot be a header`);
              })()
            : scanAnonymousSurface({
                bytes: new TextEncoder().encode(row.payload.value),
                field: row.surface,
              });
      if (row.expected.kind === "admit") {
        expect(result).toBeUndefined();
      } else {
        expect(result).toMatchObject({
          refusal: {
            code: row.expected.code,
            field: row.expected.field,
            repair: {
              params: {
                phase: row.expected.phase,
              },
            },
          },
        });
      }
    }
  });
});
