import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  RevisionManifestError,
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
} from "@karst/atlas";

import { beginPatch, slotOfNode } from "../../src/image/patch-transaction";
import { PATCH_LOADER_DEFAULTS, LoaderFailure } from "../../src/image/patch-loader";
import {
  DEFAULT_SLOT_OF_NODE,
  installClientExecutionErrorHandler,
} from "../../src/image/unhandled-error";
import * as patchCodes from "../../src/image/patch-codes";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME = join(HERE, "../../src/image");

describe("port defaults", () => {
  it("createPatchLoader defaults beginPatch to its real export", () => {
    expect(PATCH_LOADER_DEFAULTS.beginPatch).toBe(beginPatch);
  });

  it("createPatchLoader defaults installErrorHandler to its real export", () => {
    expect(PATCH_LOADER_DEFAULTS.installErrorHandler).toBe(installClientExecutionErrorHandler);
  });

  it("installClientExecutionErrorHandler defaults slotOfNode to its real export", () => {
    expect(DEFAULT_SLOT_OF_NODE).toBe(slotOfNode);
  });
});

describe("runtime contracts", () => {
  it("rejects JSON __proto__ keys before they can inject retry identity", () => {
    const image = `b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const libraryHash = `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const coldHash = `b3:${"b".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const deltaHash = `b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    const projectId = `npr2_b3:${"d".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
    const imageId = asReleaseImageId(image);
    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head: { sessionId: "session", walEpoch: "epoch", seq: 1, projectId },
      acceptedRevisionId: `apr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      acceptedTransitionId: `apt3_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      correspondenceId: `pci1_b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      rosterId: `b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const jsonWithProto = (value: object, injected: object): unknown =>
      JSON.parse(`{"__proto__":${JSON.stringify(injected)},${JSON.stringify(value).slice(1)}`);
    const base = {
      imageId,
      compilerExecutionId: image,
      projectId,
      library: [{ url: clientModuleUrl(libraryHash), hash: libraryHash }],
      cold: { url: clientModuleUrl(coldHash), hash: coldHash },
      entry: "app/main.tsx#App",
      ecosystemTouched: [],
      predecessorImageId: imageId,
      deltas: [
        {
          slot: "app/main.tsx#TaskList",
          url: clientModuleUrl(deltaHash),
          hash: deltaHash,
        },
      ],
      removed: [],
      sourceTarget,
      applicationPlan: currentClientApplicationPlanV1({
        revision: 1,
        sourceTarget,
        imageId,
        predecessorImageId: imageId,
        bindings: [],
        renames: [],
        disposals: [],
      }),
    };
    const rootInjection = jsonWithProto(base, { retryOfImageId: libraryHash });
    const deltaInjection = {
      ...base,
      deltas: [jsonWithProto(base.deltas[0]!, { retryOf: libraryHash })],
    };

    expect(() => admitPatchManifest(rootInjection)).toThrow(RevisionManifestError);
    expect(() => admitPatchManifest(deltaInjection)).toThrow(RevisionManifestError);
  });

  it("LoaderFailure is distinguishable and carries its origin", () => {
    const failure = new LoaderFailure(
      "app/main.tsx#TaskList",
      "/m/b3-dead.js",
      "b3:dead",
      "dead-url",
      "b3:old",
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toBeInstanceOf(LoaderFailure);
    expect(failure).toMatchObject({
      slot: "app/main.tsx#TaskList",
      url: "/m/b3-dead.js",
      hash: "b3:dead",
      kind: "dead-url",
      retryOf: "b3:old",
    });
  });

  it("patch-codes exports the closed set of private runtime mints", () => {
    // KST_UNCAUGHT_REACTIVE_ERROR/KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER/KST_SITE_IDENTITY_CORRESPONDENCE_INVALID are the runtime contract mints. KST_DUPLICATE_ERROR_HANDLER_INSTALL is the duplicate client
    // error-handler installation. KST_ACTIVATION_TRANSACTION_FAILED is the structural apply/rollback mint: a generic
    // throw after preflight restores last-good and raises this row. KST_SETTLING_ROUND_LIMIT_EXCEEDED and KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED are the
    // private Solid reactive-journal mints. KST_HYDRATION_FAILED is the whole-root native-hydration refusal
    // (`runtime/hydration.ts`). This list is the closed set: a code minted
    // anywhere else, or a patch-transaction code that never reaches patch-codes.ts, fails here.
    expect(Object.keys(patchCodes).sort()).toEqual([
      "KST_ACTIVATION_TRANSACTION_FAILED",
      "KST_DUPLICATE_ERROR_HANDLER_INSTALL",
      "KST_HYDRATION_FAILED",
      "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED",
      "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
      "KST_SITE_IDENTITY_CORRESPONDENCE_INVALID",
      "KST_UNCAUGHT_REACTIVE_ERROR",
      "KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER",
    ]);
    expect(patchCodes.KST_SETTLING_ROUND_LIMIT_EXCEEDED).toBe("KST_SETTLING_ROUND_LIMIT_EXCEEDED");
    expect(patchCodes.KST_UNCAUGHT_REACTIVE_ERROR).toBe("KST_UNCAUGHT_REACTIVE_ERROR");
    expect(patchCodes.KST_SITE_IDENTITY_CORRESPONDENCE_INVALID).toBe(
      "KST_SITE_IDENTITY_CORRESPONDENCE_INVALID",
    );
    expect(patchCodes.KST_DUPLICATE_ERROR_HANDLER_INSTALL).toBe(
      "KST_DUPLICATE_ERROR_HANDLER_INSTALL",
    );
    expect(patchCodes.KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED).toBe(
      "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED",
    );
    expect(patchCodes.KST_HYDRATION_FAILED).toBe("KST_HYDRATION_FAILED");
    expect(patchCodes.KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER).toBe(
      "KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER",
    );
    expect(patchCodes.KST_ACTIVATION_TRANSACTION_FAILED).toBe("KST_ACTIVATION_TRANSACTION_FAILED");
  });

  it("every KST_SITE_IDENTITY_CORRESPONDENCE_INVALID emit in client-runtime image names a closed reason", () => {
    const closed = new Set([
      "site-rename-collision",
      "host-slot-collision",
      "migration-plan-unstable",
    ]);
    const files = readdirSync(RUNTIME).filter((name) => name.endsWith(".ts"));
    const hits: string[] = [];
    for (const file of files) {
      const source = readFileSync(join(RUNTIME, file), "utf8");
      const re =
        /ClientExecutionError\(\s*KST_SITE_IDENTITY_CORRESPONDENCE_INVALID[\s\S]{0,500}?reason:\s*"([^"]+)"/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(source)) !== null) {
        hits.push(`${file}: ${match[1]}`);
      }
    }
    expect(hits.length).toBeGreaterThan(0);
    const reasons = hits.map((row) => row.slice(row.indexOf(": ") + 2));
    expect(reasons.filter((reason) => !closed.has(reason))).toEqual([]);
  });

  it("the 2b codes are literals only in patch-codes.ts", () => {
    const files = readdirSync(RUNTIME).filter(
      (name) => name.endsWith(".ts") && name !== "patch-codes.ts",
    );
    for (const file of files) {
      const source = readFileSync(join(RUNTIME, file), "utf8");
      expect(source, file).not.toMatch(/(["'`])KST_UNCAUGHT_REACTIVE_ERROR\1/);
      expect(source, file).not.toMatch(/(["'`])KST_SITE_IDENTITY_CORRESPONDENCE_INVALID\1/);
      expect(source, file).not.toMatch(/(["'`])KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER\1/);
    }
  });
});
