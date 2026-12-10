import { describe, expect, it, vi } from "vitest";
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import type {
  DependencyChangeResultV2,
  DependencyChangeStatusV2,
} from "@karst/authoring-surface/dependency-change-contract";
import { type ProjectBrowserDependencyPortV1 } from "../src/project-browser-service.js";
import { createAuthoringEvents } from "../src/authoring-events.js";

const origin = "http://127.0.0.1:3000";
const clientId = `pbc1_${"a".repeat(32)}` as const;
const bytes = (value: string) => new TextEncoder().encode(value);
const shell = new ProjectShellAssets({
  javascript: bytes("shell js"),
  stylesheet: bytes("shell css"),
  uiStylesheet: bytes("panel css"),
  graphJavascript: bytes("export class Graph {}"),
  highlighterJavascript: bytes("highlight js"),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
  programRuntimeJavascript: bytes("program runtime js"),
});

const result = (outcome: DependencyChangeResultV2["outcome"]): DependencyChangeResultV2 => ({
  revision: 2,
  outcome,
  changeId: "chg1",
  origin: "add",
  dependencyIdentity: null,
  acceptedRevisionId: null,
  changed: [],
  newPackages: [],
  warnings: [],
  diagnostics: [],
});
const direct: DependencyChangeStatusV2["direct"] = [
  { name: "left-pad", range: "^1.3.0", version: "1.3.0", dev: true, release: false },
];

function fixture(port: ProjectBrowserDependencyPortV1 | undefined) {
  const gateway = createAuthoringGateway({
    events: createAuthoringEvents(() => undefined),
    browserOrigin: `${origin}/`,
    shell,
    mintClientId: () => clientId,
    dependencies: () => port,
  });
  // The first page request mints the client the guarded route accepts.
  const ready = gateway.handle(
    new Request(`${origin}/`, {
      headers: { host: "127.0.0.1:3000", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
    }),
  );
  // A `null` header value omits that header.
  const post = async (value: unknown, overrides: Record<string, string | null> = {}) => {
    await ready;
    const headers = new Headers({
      host: "127.0.0.1:3000",
      origin,
      [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
      "content-type": "application/json",
    });
    for (const [name, header] of Object.entries(overrides)) {
      if (header === null) headers.delete(name);
      else headers.set(name, header);
    }
    return gateway.handle(
      new Request(`${origin}/__karst/dependencies/commands`, {
        method: "POST",
        body: JSON.stringify(value),
        headers,
      }),
    );
  };
  return { post };
}

describe("browser dependency route", () => {
  it("answers 404 while the port is absent", async () => {
    const f = fixture(undefined);
    expect((await f.post({ kind: "status" })).status).toBe(404);
  });

  it("owns the operation, forwards it, and reads status, confirm and decline", async () => {
    const port = {
      run: vi.fn(async () => result("accepted")),
      confirm: vi.fn(async () => result("declined")),
      status: vi.fn(() => ({ pending: null, last: result("unchanged"), ended: [], waiting: [] })),
      direct: vi.fn(async () => direct),
    } satisfies ProjectBrowserDependencyPortV1;
    const f = fixture(port);
    const added = await f.post({ kind: "add", name: "left-pad", range: "^1.0.0", dev: true });
    expect(added.status).toBe(200);
    expect(await added.json()).toMatchObject({ outcome: "accepted" });
    expect(port.run).toHaveBeenCalledWith({
      kind: "add",
      name: "left-pad",
      range: "^1.0.0",
      dev: true,
    });
    await f.post({ kind: "update" });
    expect(port.run).toHaveBeenLastCalledWith({ kind: "update" });
    await f.post({ kind: "confirm", changeId: "chg1" });
    expect(port.confirm).toHaveBeenLastCalledWith("chg1", true);
    await f.post({ kind: "decline", changeId: "chg1" });
    expect(port.confirm).toHaveBeenLastCalledWith("chg1", false);
    const read = await f.post({ kind: "status" });
    expect(read.status).toBe(200);
    // The reply joins the transaction's state and the accepted direct list.
    expect(await read.json()).toEqual({
      pending: null,
      last: result("unchanged"),
      ended: [],
      waiting: [],
      direct,
    });
  });

  it("refuses bad shapes with 400 and foreign or absent origins with 403 before reaching the port", async () => {
    const port = {
      run: vi.fn(),
      confirm: vi.fn(),
      status: vi.fn(),
      direct: vi.fn(),
    } satisfies ProjectBrowserDependencyPortV1;
    const f = fixture(port);
    for (const body of [
      { kind: "add", name: "Not A Name" },
      { kind: "add" },
      { kind: "remove", name: "x", extra: 1 },
      { kind: "confirm" },
      { kind: "bogus" },
      { kind: "status", extra: 1 },
      [],
    ]) {
      const response = await f.post(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: expect.stringMatching(/^KST_[A-Z0-9_]+$/u) }],
      });
    }
    expect((await f.post({ kind: "status" }, { origin: "http://evil.test" })).status).toBe(403);
    // A registered client without an Origin is refused like every other Karst mutation route.
    const originless = await f.post({ kind: "add", name: "left-pad" }, { origin: null });
    expect(originless.status).toBe(403);
    expect(await originless.text()).toBe("project-origin-refused");
    expect(port.run).not.toHaveBeenCalled();
    expect(port.confirm).not.toHaveBeenCalled();
    expect(port.status).not.toHaveBeenCalled();
  });

  it("turns a thrown coded error into a 409 refusal", async () => {
    const repair = { id: "retry", params: {} };
    const port = {
      run: vi.fn(async () => {
        throw Object.assign(new Error("another change is running"), {
          code: "KST_PEER_CONFLICT",
          fault: "user",
          repair,
        });
      }),
      confirm: vi.fn(),
      status: vi.fn(),
      direct: vi.fn(),
    } satisfies ProjectBrowserDependencyPortV1;
    const f = fixture(port);
    const response = await f.post({ kind: "remove", name: "left-pad" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_PEER_CONFLICT",
          fault: "user",
          message: "another change is running",
          repair,
        },
      ],
    });
  });
});
