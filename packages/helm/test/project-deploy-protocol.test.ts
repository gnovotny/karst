// The deploy route's codec: commands, and status replies for each deploy state and the list.
import { describe, expect, test } from "vitest";
import {
  PROJECT_DEPLOY_LIST_MAX,
  parseProjectDeployCommandV1,
  parseProjectDeployStatusV1,
} from "../src/project-deploy-protocol";

const ID = "0b7f2d1c-0000-4000-8000-000000000000";
const status = (
  deploy: unknown,
  availability: unknown = { available: true },
  deploys: unknown = [],
) => ({
  revision: 3,
  outcome: "deploy-status",
  availability,
  deploy,
  deploys,
});
const RECORD = {
  deployId: ID,
  deployedAt: 1_795_444_920_000,
  updatedAt: null,
  acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
  url: "https://my-app.brisk-otter.workers.dev",
  expiresAt: 1_795_448_520_000,
  standing: "available",
  claimUrl: "https://dash.cloudflare.com/claim/abc",
};
const { claimUrl: _claim, ...ENDED_BASE } = RECORD;
const ENDED = { ...ENDED_BASE, standing: "expired" };

describe("deploy command", () => {
  test("is a status, a deploy with the terms accepted, a delete or a forget", () => {
    for (const command of [
      { kind: "status" },
      { kind: "status", deployId: ID },
      { kind: "deploy", acceptTerms: true },
      { kind: "update", deployId: ID },
      { kind: "update", deployId: ID, resetData: true },
      { kind: "delete", deployId: ID },
      { kind: "forget", deployId: ID },
    ])
      expect(parseProjectDeployCommandV1(command)).toEqual(command);
  });

  test("refuses a deploy without the terms, a delete or forget without an id, and any other key", () => {
    for (const command of [
      { kind: "deploy" },
      { kind: "deploy", acceptTerms: "yes" },
      { kind: "update" },
      { kind: "update", deployId: ID, resetData: false },
      { kind: "delete" },
      { kind: "forget" },
      { kind: "delete", deployId: "a/b" },
      { kind: "status", deployId: "" },
      { kind: "status", token: "x" },
      { kind: "probe" },
      null,
      [],
    ])
      expect(() => parseProjectDeployCommandV1(command), JSON.stringify(command)).toThrow(
        TypeError,
      );
  });
});

describe("deploy status", () => {
  test("carries each state, the availability and the list", () => {
    for (const deploy of [
      { kind: "idle" },
      { kind: "running", deployId: ID, stage: "creating-account" },
      { kind: "running", deployId: ID, stage: "uploading", updates: ID },
      { kind: "deployed", deployId: ID },
      { kind: "updated", deployId: ID, updates: ID },
      {
        kind: "failed",
        deployId: ID,
        diagnostics: [{ code: "KST_CLOUDFLARE_RELAY_LIMITED", message: "429" }],
      },
      { kind: "deleted", deployId: ID },
    ])
      expect(parseProjectDeployStatusV1(status(deploy)).deploy).toEqual(deploy);
    const blocked = {
      available: false,
      diagnostic: { code: "KST_CLOUDFLARE_DEPLOY_NETWORK_UNAVAILABLE", message: "no relay" },
    };
    expect(parseProjectDeployStatusV1(status({ kind: "idle" }, blocked)).availability).toEqual(
      blocked,
    );
    const deploys = [
      RECORD,
      { ...RECORD, updatedAt: 1_795_444_930_000 },
      ENDED,
      { ...ENDED, standing: "token-refused" },
    ];
    expect(
      parseProjectDeployStatusV1(status({ kind: "idle" }, { available: true }, deploys)).deploys,
    ).toEqual(deploys);
    // Live rows past the list's size are kept, so a long list parses.
    const live = Array.from({ length: PROJECT_DEPLOY_LIST_MAX + 1 }, () => RECORD);
    expect(
      parseProjectDeployStatusV1(status({ kind: "idle" }, { available: true }, live)).deploys,
    ).toHaveLength(PROJECT_DEPLOY_LIST_MAX + 1);
    // A list change the service could not save yet.
    const unsaved = { code: "KST_PROJECT_HOST_OPERATION_FAILED", message: "ENOSPC" };
    expect(parseProjectDeployStatusV1({ ...status({ kind: "idle" }), unsaved }).unsaved).toEqual(
      unsaved,
    );
  });

  test("refuses a link that is not https, an unknown stage, a failure without codes, and a token", () => {
    for (const deploy of [
      { kind: "deployed", deployId: ID, url: RECORD.url },
      { kind: "running", deployId: ID, stage: "solving" },
      { kind: "failed", deployId: ID, diagnostics: [] },
    ])
      expect(() => parseProjectDeployStatusV1(status(deploy)), JSON.stringify(deploy)).toThrow(
        TypeError,
      );
    for (const record of [
      { ...RECORD, url: "http://my-app.workers.dev" },
      { ...RECORD, claimUrl: "javascript:alert(1)" },
      { ...RECORD, standing: "claimed" },
      { ...RECORD, apiToken: "secret" },
      { ...RECORD, removal: { token: "secret" } },
      // The claim link goes with an available deploy only, and an available one has it.
      { ...ENDED, claimUrl: RECORD.claimUrl },
      { ...ENDED, standing: "available" },
      { ...RECORD, deployedAt: 1.5 },
      { ...RECORD, updatedAt: "now" },
    ])
      expect(
        () => parseProjectDeployStatusV1(status({ kind: "idle" }, { available: true }, [record])),
        JSON.stringify(record),
      ).toThrow(TypeError);
    expect(() =>
      parseProjectDeployStatusV1({ ...status({ kind: "idle" }), unsaved: { code: "nope" } }),
    ).toThrow(TypeError);
  });
});
