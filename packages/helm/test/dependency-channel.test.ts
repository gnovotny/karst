// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import type {
  DependencyChangeResultV2,
  DependencyChangeStatusV2,
} from "@karst/authoring-surface/dependency-change-contract";
import { createDependencyChannel } from "../src/panel";

const result = (over: Partial<DependencyChangeResultV2> = {}): DependencyChangeResultV2 => ({
  revision: 2,
  outcome: "accepted",
  changeId: "chg1",
  origin: "add",
  dependencyIdentity: "dep1",
  acceptedRevisionId: "rev1",
  changed: [],
  newPackages: [],
  warnings: [],
  diagnostics: [],
  ...over,
});
const held = result({
  outcome: "confirmation-required",
  acceptedRevisionId: null,
  dependencyIdentity: null,
  newPackages: [{ name: "left-pad", versions: ["1.3.0"], maintainers: ["alice"] }],
});

describe("dependency channel", () => {
  const channel = (
    respond: (body: unknown) => Response | Promise<Response>,
    clientId: string | null = "pbc1_test",
  ) => {
    const bodies: unknown[] = [];
    return {
      bodies,
      channel: createDependencyChannel({
        clientId: () => clientId,
        fetch: async (_url, init) => {
          const body = JSON.parse(init.body as string) as unknown;
          bodies.push(body);
          return respond(body);
        },
      }),
    };
  };

  test("posts commands and owns served results and status", async () => {
    const status: DependencyChangeStatusV2 = {
      pending: held,
      last: null,
      ended: [],
      waiting: [held.changeId],
      direct: [{ name: "left-pad", range: "^1.3.0", version: "1.3.0", dev: false, release: false }],
    };
    const f = channel((body) =>
      Response.json((body as { kind: string }).kind === "status" ? status : result()),
    );
    expect(await f.channel.run({ kind: "add", name: "left-pad" })).toMatchObject({
      kind: "served",
      value: { outcome: "accepted" },
    });
    expect(await f.channel.resolve("chg1", false)).toMatchObject({ kind: "served" });
    expect(await f.channel.status()).toMatchObject({
      kind: "served",
      value: { pending: { outcome: "confirmation-required" }, direct: [{ name: "left-pad" }] },
    });
    expect(f.bodies).toEqual([
      { kind: "add", name: "left-pad" },
      { kind: "decline", changeId: "chg1" },
      { kind: "status" },
    ]);
  });

  test("distinguishes unavailable, refused and unknown", async () => {
    expect(await channel(() => new Response("", { status: 404 })).channel.status()).toEqual({
      kind: "unavailable",
    });
    // A page without a project client identity cannot tell whether the route exists.
    expect(await channel(() => Response.json({}), null).channel.status()).toEqual({
      kind: "unknown",
      message: "This page has no project client identity.",
    });
    const refused = channel(() =>
      Response.json(
        {
          revision: 1,
          outcome: "refused",
          diagnostics: [{ code: "KST_PEER_CONFLICT", fault: "user", message: "busy" }],
        },
        { status: 409 },
      ),
    );
    expect(await refused.channel.run({ kind: "update" })).toEqual({
      kind: "refused",
      diagnostics: [{ code: "KST_PEER_CONFLICT", fault: "user", message: "busy" }],
    });
    expect(
      await channel(() => new Response("boom", { status: 500 })).channel.run({ kind: "update" }),
    ).toMatchObject({ kind: "unknown" });
    expect(await channel(() => Response.json({ revision: 2 })).channel.status()).toMatchObject({
      kind: "unknown",
    });
  });
});
