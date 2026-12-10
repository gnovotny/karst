import { describe, expect, it } from "vitest";
import { queryVersionId, type QueryScopeId } from "@karst/server-operation/query";

import {
  ANONYMOUS_ATTACHMENT_EXTRACTION_SITES,
  createAnonymousSessionIncarnationProducer,
  mintAnonymousContext,
  rejectAnonymousAttachmentClaims,
} from "../src/local-anonymous-perimeter.js";
import { authorizeQueryScopeAttachment, mintQueryScope } from "../src/query-scope.js";
import type { AnonymousSessionIncarnation } from "../src/server-operation-transport.js";
import {
  ANONYMOUS_ATTACHMENT_TABLE,
  type AttachmentCarrier,
} from "./fixtures/anonymous-perimeter/index.js";

describe("anonymous perimeter host-minted context", () => {
  it("mints the golden baseline from authority-only arguments", () => {
    const baseline = ANONYMOUS_ATTACHMENT_TABLE.find((row) => row.expected.kind === "mint");
    expect(baseline).toBeDefined();
    if (baseline === undefined || baseline.expected.kind !== "mint") return;

    expect(
      mintAnonymousContext(
        { localAppId: baseline.expected.context.localAppId },
        {
          versionId: baseline.expected.context.versionId,
          sessionIncarnation: baseline.expected.context
            .sessionIncarnation as unknown as AnonymousSessionIncarnation,
          queryScope: baseline.expected.context.queryScope as unknown as QueryScopeId,
        },
        baseline.expected.context.requestId,
      ),
    ).toEqual({ context: baseline.expected.context });
  });

  it("refuses an unmintable context under the closed context-mint phase", () => {
    expect(
      mintAnonymousContext({ localAppId: "local-app:fixture" }, undefined, "request:host-minted"),
    ).toEqual({
      refusal: {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN",
        fault: "system",
        message: "anonymous request context could not be minted",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "context-mint",
            reason: "context-authority-unavailable",
          },
        },
      },
    });
  });

  it("drives the enumerated extraction sites through every fixture row", () => {
    const carriers = new Set<AttachmentCarrier>(
      ANONYMOUS_ATTACHMENT_EXTRACTION_SITES.map((site) => site.carrier),
    );
    expect(carriers).toEqual(
      new Set<AttachmentCarrier>([
        "header",
        "query-param",
        "url-segment",
        "json-member",
        "cookie",
        "forwarded-header",
      ]),
    );
    // The rows below drive every extraction site, not a subset.
    expect(
      new Set(
        ANONYMOUS_ATTACHMENT_TABLE.flatMap((row) =>
          row.claim === null ? [] : [row.claim.carrier],
        ),
      ),
    ).toEqual(carriers);

    for (const row of ANONYMOUS_ATTACHMENT_TABLE) {
      if (row.expected.kind !== "refuse") continue;
      expect(rejectAnonymousAttachmentClaims(row.claim), row.id).toMatchObject({
        refusal: {
          code: row.expected.code,
          field: row.expected.field,
          carrier: row.expected.carrier,
          repair: {
            params: {
              phase: row.expected.phase,
            },
          },
        },
      });
    }
  });

  it("extracts each representative from its raw request carrier", () => {
    for (const row of ANONYMOUS_ATTACHMENT_TABLE) {
      if (row.expected.kind !== "refuse" || row.claim === null || "tail" in row) {
        continue;
      }
      const values = Array.isArray(row.claim.value) ? row.claim.value : [row.claim.value];
      const request = (() => {
        switch (row.claim.carrier) {
          case "header":
          case "forwarded-header":
            return { headers: { [row.claim.name]: row.claim.value } };
          case "query-param": {
            const query = new URLSearchParams();
            for (const value of values) query.append(row.claim.name, value);
            return { url: `/todo/create?${query.toString()}` };
          }
          case "url-segment":
            return {
              url: `/todo/create/${row.claim.name}/${encodeURIComponent(values[0]!)}`,
            };
          case "json-member":
            return { json: { [row.claim.name]: row.claim.value } };
          case "cookie":
            return {
              headers: {
                cookie: `${row.claim.name}=${encodeURIComponent(values[0]!)}`,
              },
            };
        }
      })();

      expect(rejectAnonymousAttachmentClaims(request), row.id).toMatchObject({
        refusal: {
          field: row.expected.field,
          carrier: row.expected.carrier,
          repair: { params: { phase: row.expected.phase } },
        },
      });
    }
  });

  it("keeps a signed-in request's scope apart from the signed-out scope under one incarnation", () => {
    const producer = createAnonymousSessionIncarnationProducer("anonymous-session:host-process");
    const signedOut = Object.freeze({
      tenantId: "local-app:fixture",
      me: null,
      requestId: "request:host-minted",
    });
    const signedIn = Object.freeze({ ...signedOut, me: Object.freeze({ id: "user:ada" }) });
    const pins = Object.freeze({
      programId: "program:fixture",
      activationId: "activation:fixture",
    });
    const version = queryVersionId("query-version:fixture");
    const session = producer.current();
    if (session === undefined) throw new Error("no session");
    const minted = mintQueryScope(signedOut, pins, session);
    if (!minted.ok) throw new Error("scope did not mint");

    expect(
      authorizeQueryScopeAttachment(minted.scope, signedOut, pins, session, version, version),
    ).toMatchObject({ ok: true });
    expect(
      authorizeQueryScopeAttachment(minted.scope, signedIn, pins, session, version, version),
    ).toMatchObject({
      ok: false,
      refusal: { repair: { params: { reason: "scope-narrowing-mismatch" } } },
    });
  });

  it("retires stale incarnations while the live incarnation admits its scope", () => {
    const producer = createAnonymousSessionIncarnationProducer("anonymous-session:host-process");
    const request = Object.freeze({
      tenantId: "local-app:fixture",
      me: null,
      requestId: "request:host-minted",
    });
    const pins = Object.freeze({
      programId: "program:fixture",
      activationId: "activation:fixture",
    });
    const version = queryVersionId("query-version:fixture");

    const staleSession = producer.current();
    expect(staleSession).toBeDefined();
    if (staleSession === undefined) return;
    const staleMint = mintQueryScope(request, pins, staleSession);
    expect(staleMint.ok).toBe(true);
    if (!staleMint.ok) return;

    const liveSession = producer.advanceActivation();
    const liveMint = mintQueryScope(request, pins, liveSession);
    expect(liveMint.ok).toBe(true);
    if (!liveMint.ok) return;

    expect(
      authorizeQueryScopeAttachment(staleMint.scope, request, pins, liveSession, version, version),
    ).toMatchObject({
      ok: false,
      refusal: {
        repair: { params: { reason: "scope-narrowing-mismatch" } },
      },
    });
    expect(
      authorizeQueryScopeAttachment(liveMint.scope, request, pins, liveSession, version, version),
    ).toMatchObject({ ok: true });

    producer.retireProcess();
    expect(producer.current()).toBeUndefined();
  });
});
