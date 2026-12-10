// Helm's local Export route: the zip the route answers is the
// karstbox's zip of the same tree, refusals are coded, and the probe reports without exporting.
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { MessageChannel } from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { FFLATE_PATH, zipExport, type ZipSync } from "../../browser-runtime/web/export-project.js";
import { parseProjectExportExcludedAttachmentsV1 } from "@karst/helm/project-export-protocol";

import { createAuthoringEvents } from "../src/authoring-events.js";
import { createBoundaryChannel } from "../src/boundary-channel.js";
import {
  createLocalProjectExport,
  handleProjectExport,
  projectExportName,
} from "../src/project-export-route.js";
import type { ProjectExportRequestV1 } from "../src/control-protocol.js";
import {
  streamedExportOutcome,
  type AcceptedHistoryEjectReader,
  type ProjectExportOutcomeV1,
  type ProjectExportPortV1,
} from "../src/source-export.js";

/** The pinned fflate's browser build, the file the karstbox page loads from the image. */
const fflate = (await import(
  new URL(`../../browser-runtime/${FFLATE_PATH}`, import.meta.url).href
)) as {
  readonly zipSync: ZipSync;
};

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
const ROOT = "/projects/My Project";
const ACCEPTED = {
  acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
} as const;
const TREE = new Map([
  [
    "package.json",
    bytes(
      '{"name":"my-project","dependencies":{"karst":"file:.karst-release/karst-runtime.tgz"}}\n',
    ),
  ],
  ["src/app.tsx", bytes("export default () => <main>Hello</main>;\n")],
  [".karst-release/karst-runtime.tgz", Uint8Array.of(1, 2, 3)],
  ["pnpm-lock.yaml", bytes("lockfileVersion: '9.0'\n")],
  ["eject.json", bytes("{}\n")],
]);
const exported = (
  files: Iterable<readonly [string, Uint8Array]>,
  excludedAttachments?: Extract<
    ProjectExportOutcomeV1,
    { outcome: "exported" }
  >["excludedAttachments"],
): ProjectExportOutcomeV1 =>
  streamedExportOutcome({
    outcome: "exported",
    ...ACCEPTED,
    files: [...files].map(([path, body]) => ({ path, bytes: body })),
    ...(excludedAttachments === undefined ? {} : { excludedAttachments }),
  });
const missing = {
  code: "KST_INSTALLED_PACKAGE_MISSING" as const,
  message: "eject needs the release's package-manager policy",
  repair: { id: "regenerate-project-installation", params: {} },
};

const rawDrizzle = {
  code: "KST_EJECT_SQLITE_RAW_DRIZZLE" as const,
  message: "src/db.ts imports drizzle-orm; a SQLite export cannot carry raw Drizzle",
  repair: { id: "export-postgres", params: {} },
};
/** The accepted history the route hands the port's mode probe; a fake, never read here. */
const HISTORY = {} as AcceptedHistoryEjectReader;

function fixture(
  outcome: () => Promise<ProjectExportOutcomeV1>,
  availability: ProjectExportPortV1["availability"] = async () => ({ available: true }),
  databases?: NonNullable<ProjectExportPortV1["databases"]>,
) {
  const requests: ProjectExportRequestV1[] = [];
  const port = {
    export: vi.fn(),
    availability: vi.fn(availability),
    databases: databases === undefined ? undefined : vi.fn(databases),
  };
  const route = createLocalProjectExport({
    root: ROOT,
    port,
    history: () => HISTORY,
    exportFrom: async (request) => {
      requests.push(request);
      return outcome();
    },
  });
  const gateway = createAuthoringGateway({
    events: createAuthoringEvents(() => undefined),
    browserOrigin: `${origin}/`,
    shell,
    mintClientId: () => clientId,
    projectExport: route,
  });
  // The first page request mints the client the guarded route accepts.
  const ready = gateway.handle(
    new Request(`${origin}/`, {
      headers: { host: "127.0.0.1:3000", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
    }),
  );
  const post = async (value: unknown, headers: Record<string, string> = {}) => {
    await ready;
    return gateway.handle(
      new Request(`${origin}/__karst/project/export`, {
        method: "POST",
        body: JSON.stringify(value),
        headers: {
          host: "127.0.0.1:3000",
          origin,
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
          "content-type": "application/json",
          ...headers,
        },
      }),
    );
  };
  return { post, requests, port };
}

describe("local export route", () => {
  it("answers karstbox's zip of the exported tree, named after the project", async () => {
    const f = fixture(async () => exported(TREE));
    const response = await f.post({ kind: "export" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="My-Project-export.zip"',
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(zipExport(TREE, fflate.zipSync));
    // The local export asks the runtime-archive form (no `karstConfig`) and is base-only.
    expect(f.requests).toEqual([{ name: "My-Project" }]);
    expect(f.port.availability).not.toHaveBeenCalled();
    expect(
      parseProjectExportExcludedAttachmentsV1(response.headers.get("x-karst-excluded-attachments")),
    ).toEqual([]);
  });

  it("crosses the boundary channel as a buffered reply: the head with the whole zip, then its end", async () => {
    const route = createLocalProjectExport({
      root: ROOT,
      port: { export: vi.fn(), availability: async () => ({ available: true }) },
      history: () => HISTORY,
      exportFrom: async () => exported(TREE),
    });
    const kinds: string[] = [];
    const { port1, port2 } = new MessageChannel();
    const rethrow = (error: unknown): never => {
      throw error;
    };
    const authoring = createBoundaryChannel(port1, {
      onError: rethrow,
      requests: {
        route: { handle: (_member, body) => handleProjectExport(body as Uint8Array, route) },
      },
      timing: (record) => kinds.push(record.kind),
    });
    const serving = createBoundaryChannel(port2, { onError: rethrow });
    try {
      const response = (await serving.request(
        "route",
        "export",
        bytes(JSON.stringify({ kind: "export" })),
      )) as Response;
      expect(response.status).toBe(200);
      expect(response.headers.get("content-disposition")).toBe(
        'attachment; filename="My-Project-export.zip"',
      );
      expect(kinds).toEqual(["reply route.export"]);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(zipExport(TREE, fflate.zipSync));
      // The archive crossed in the reply; the read past it pulled only its end.
      expect(kinds).toEqual(["reply route.export", "chunk"]);
    } finally {
      authoring.close();
      serving.close();
    }
  });

  it("names the program attachments a base-only export leaves out", async () => {
    const excluded = [
      { programId: "mprog_a", revisionId: "mrev_1", status: "active" as const },
      { programId: "mprog_b", revisionId: "mrev_2", status: "suspended" as const },
    ];
    const response = await fixture(async () => exported(TREE, excluded)).post({ kind: "export" });
    expect(response.status).toBe(200);
    expect(
      parseProjectExportExcludedAttachmentsV1(response.headers.get("x-karst-excluded-attachments")),
    ).toEqual(excluded);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(zipExport(TREE, fflate.zipSync));
  });

  it("refuses an exporter refusal coded, and an incomplete tree as a system fault", async () => {
    const refused = fixture(async () => ({ outcome: "refused", diagnostics: [missing] }));
    const refusal = await refused.post({ kind: "export" });
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toEqual({
      revision: 1,
      outcome: "refused",
      diagnostics: [missing],
    });

    const without = (path: string) => [...TREE].filter(([name]) => name !== path);
    for (const files of [
      [],
      without("package.json"),
      [...TREE, ["../escape", bytes("x")] as const],
      [...TREE, ["src/app.tsx", bytes("again")] as const],
    ]) {
      const response = await fixture(async () => exported(files)).post({ kind: "export" });
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_PROJECT_HOST_OPERATION_FAILED",
            fault: "system",
            repair: { params: { reason: "session-state-failed" } },
          },
        ],
      });
    }
  });

  it("asks the mode a command names, and none for the project's default", async () => {
    const f = fixture(async () => exported(TREE));
    for (const command of [
      { kind: "export", database: "sqlite" },
      { kind: "export", database: "postgres" },
      { kind: "export" },
    ]) {
      expect((await f.post(command)).status).toBe(200);
    }
    expect(f.requests).toEqual([
      { name: "My-Project", database: "sqlite" },
      { name: "My-Project", database: "postgres" },
      { name: "My-Project" },
    ]);
  });

  it("probes each mode and the default without exporting", async () => {
    const mustNotExport = async (): Promise<ProjectExportOutcomeV1> => {
      throw new Error("must not export");
    };
    // A port without its own mode probe: Postgres by default, both modes available.
    const plain = fixture(mustNotExport);
    expect(await (await plain.post({ kind: "probe" })).json()).toEqual({
      revision: 2,
      default: "postgres",
      modes: { sqlite: { available: true }, postgres: { available: true } },
    });

    // The port's probe names the default and refuses one mode with its export's refusal.
    const probed = fixture(mustNotExport, undefined, async () => ({
      default: "sqlite",
      refused: { sqlite: rawDrizzle },
    }));
    expect(await (await probed.post({ kind: "probe" })).json()).toEqual({
      revision: 2,
      default: "sqlite",
      modes: {
        sqlite: { available: false, diagnostic: rawDrizzle },
        postgres: { available: true },
      },
    });
    expect(probed.port.databases).toHaveBeenCalledWith({ history: HISTORY, projectRoot: ROOT });

    // A whole-export refusal makes both modes unavailable with it; the default still shows.
    const unavailable = fixture(
      mustNotExport,
      async () => ({ available: false, diagnostic: missing }),
      async () => ({ default: "sqlite", refused: { sqlite: rawDrizzle } }),
    );
    const response = await unavailable.post({ kind: "probe" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      revision: 2,
      default: "sqlite",
      modes: {
        sqlite: { available: false, diagnostic: missing },
        postgres: { available: false, diagnostic: missing },
      },
    });
    expect([plain, probed, unavailable].map((f) => f.requests)).toEqual([[], [], []]);
  });

  it("refuses bad shapes and foreign origins before exporting, and answers 404 without an exporter", async () => {
    const f = fixture(async () => exported(TREE));
    for (const body of [
      { kind: "bogus" },
      { kind: "export", extra: 1 },
      { kind: "export", database: "mysql" },
      { kind: "probe", database: "sqlite" },
      [],
    ]) {
      const response = await f.post(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: expect.stringMatching(/^KST_[A-Z0-9_]+$/u) }],
      });
    }
    expect((await f.post({ kind: "export" }, { "content-type": "text/plain" })).status).toBe(415);
    expect((await f.post({ kind: "export" }, { origin: "http://evil.test" })).status).toBe(403);
    expect(f.requests).toEqual([]);

    const gateway = createAuthoringGateway({
      events: createAuthoringEvents(() => undefined),
      browserOrigin: `${origin}/`,
      shell,
      mintClientId: () => clientId,
    });
    await gateway.handle(
      new Request(`${origin}/`, {
        headers: { host: "127.0.0.1:3000", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
      }),
    );
    const absent = await gateway.handle(
      new Request(`${origin}/__karst/project/export`, {
        method: "POST",
        body: JSON.stringify({ kind: "probe" }),
        headers: {
          host: "127.0.0.1:3000",
          origin,
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
          "content-type": "application/json",
        },
      }),
    );
    expect(absent.status).toBe(404);
  });

  it("names the export after the project directory, as an export name", () => {
    expect(projectExportName("/work/todo-app")).toBe("todo-app");
    expect(projectExportName("/work/.My App!")).toBe("My-App-");
    expect(projectExportName("/work/___")).toBe("project");
    expect(projectExportName(`/work/${"a".repeat(80)}`)).toBe("a".repeat(64));
  });
});
