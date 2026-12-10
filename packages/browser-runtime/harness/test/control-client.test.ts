// The page as a control client of the service process (`web/control-client.js`): the bytes a real
// control server sends for `inspect` and `export`, carried over a counted MessagePort pair as the
// browser runtime carries a byte-channel connection, and the page's completeness checks on them.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageChannel } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";

import { hashCanonicalId } from "@karst/crypto";
import { nodeDuplexChannel } from "@karst/os/node";
import {
  PROJECT_FOUNDATION_STATUS,
  type ControlProtocolHandler,
  type DeferredControlProtocolHandler,
  nodeControlFileSystem,
  nodeProjectRootFileSystem,
  startControlServer,
  validateProjectRoot,
} from "@karst/project-service";
import { authoringUnavailable } from "@karst/project-service/diagnostics";

import { exportOverLink, inspectOverLink } from "../../web/control-client.js";
import { ACCEPTOR_SIDE, createLinkCounts, openLink } from "../../web/protocol.js";

const REVISION = `apr2_b3:${"1".repeat(32)}` as const;
const RECORD = `aprr3_b3:${"2".repeat(32)}` as const;
const APP = new TextEncoder().encode("export default () => null;\n");
/** A tree whose manifest records `app`'s digest under `accepted`'s head. */
function tree(app = APP, accepted = { acceptedRevisionId: REVISION, acceptedRecordId: RECORD }) {
  const manifest = {
    accepted,
    authored: [
      {
        path: "src/App.tsx",
        kind: "source",
        digest: hashCanonicalId("b3:", APP),
        byteLength: APP.byteLength,
      },
    ],
    assets: [],
  };
  return [
    { path: "eject.json", bytes: new TextEncoder().encode(`${JSON.stringify(manifest)}\n`) },
    { path: "src/App.tsx", bytes: app },
  ];
}
const FILES = tree();
/** Export files as the control port carries them: stream items, one file each. */
function fileStream(files: readonly { path: string; bytes: Uint8Array }[]) {
  return new ReadableStream<{ path: string; bytes: Uint8Array }>({
    start(controller) {
      for (const file of files) controller.enqueue(file);
      controller.close();
    },
  });
}
const EXPORT_REQUEST = { name: "app" };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Every byte a native control server with `handler` answers to `request`. */
async function serverReply(
  request: Record<string, unknown>,
  handler?: ControlProtocolHandler | DeferredControlProtocolHandler,
): Promise<Uint8Array> {
  const root = await mkdtemp(join(tmpdir(), "karst-page-control-"));
  roots.push(root);
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "sqlite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
    }),
  );
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  const server = await startControlServer(
    project,
    {
      fs: nodeControlFileSystem,
      channel: nodeDuplexChannel,
      randomToken: () => "a".repeat(32),
    },
    handler ?? {
      status: async () => PROJECT_FOUNDATION_STATUS,
      exportProject: async () => ({
        outcome: "exported",
        acceptedRevisionId: REVISION,
        acceptedRecordId: RECORD,
        files: fileStream(FILES),
      }),
    },
  );
  try {
    const socket = await nodeDuplexChannel.connect(project.controlSocketPath);
    const chunks: Buffer[] = [];
    const ended = new Promise<void>((resolve, reject) => {
      socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      socket.once("end", () => resolve());
      socket.once("error", reject);
    });
    socket.end(`${JSON.stringify({ protocol: "project-control", revision: 12, ...request })}\n`);
    await ended;
    socket.destroy();
    return Uint8Array.from(Buffer.concat(chunks));
  } finally {
    await server.close();
  }
}

/**
 * A page link whose listener end answers the request with `reply` in chunks of `chunk` bytes.
 * `cut` stops after that many bytes and reports the listener's Worker gone instead of ending.
 */
function answeringLink(
  reply: Uint8Array,
  { chunk = 7, cut }: { chunk?: number; cut?: number } = {},
) {
  const pair = new MessageChannel();
  const counts = createLinkCounts();
  const gone: Array<() => void> = [];
  const requests: unknown[] = [];
  const decoder = new TextDecoder();
  let request = "";
  const listener = openLink(pair.port2 as unknown as MessagePort, counts, ACCEPTOR_SIDE, {
    message: (message) => {
      const data = message as { t: string; b?: ArrayBuffer };
      if (data.t === "d") request += decoder.decode(data.b);
      if (data.t !== "end") return;
      requests.push(JSON.parse(request));
      const limit = cut ?? reply.byteLength;
      for (let offset = 0; offset < limit; offset += chunk) {
        const copy = reply.slice(offset, Math.min(offset + chunk, limit));
        listener.post({ t: "d", b: copy.buffer }, [copy.buffer]);
      }
      if (cut === undefined) listener.post({ t: "end" });
      else for (const onGone of gone) onGone();
    },
    messageError: () => undefined,
    drained: () => undefined,
  });
  const link = {
    port: pair.port1 as unknown as MessagePort,
    counts,
    watch: (onGone: () => void) => {
      gone.push(onGone);
      return () => undefined;
    },
  };
  return {
    link,
    requests,
    close: () => {
      listener.close();
      pair.port1.close();
    },
  };
}

describe("page control client", () => {
  it("receives a real export archive, verifies it and returns the tree", async () => {
    const reply = await serverReply({ method: "export", ...EXPORT_REQUEST });
    const { link, requests, close } = answeringLink(reply);
    try {
      const result = await exportOverLink(link, EXPORT_REQUEST);
      if (!result.ok) throw new Error(JSON.stringify(result));
      expect(requests).toEqual([
        { protocol: "project-control", revision: 12, method: "export", ...EXPORT_REQUEST },
      ]);
      expect([...result.files]).toEqual(FILES.map((file) => [file.path, file.bytes]));
      expect(result.acceptedRecordId).toBe(RECORD);
    } finally {
      close();
    }
  });

  it("a real control server hands the export's database mode to the exporter", async () => {
    const asked: unknown[] = [];
    const reply = await serverReply(
      { method: "export", name: "app", database: "sqlite" },
      {
        status: async () => PROJECT_FOUNDATION_STATUS,
        exportProject: async (request) => {
          asked.push(request);
          return {
            outcome: "exported",
            acceptedRevisionId: REVISION,
            acceptedRecordId: RECORD,
            files: fileStream(FILES),
          };
        },
      },
    );
    expect(asked).toEqual([{ name: "app", database: "sqlite" }]);
    const { link, close } = answeringLink(reply);
    try {
      expect((await exportOverLink(link, { name: "app", database: "sqlite" })).ok).toBe(true);
    } finally {
      close();
    }
  });

  it("sends runtimeUrl and database only when the request has them", async () => {
    const runtimeUrl = "https://karstbox.example/runtime/karst-b3-0123abcd.tgz";
    const reply = await serverReply({ method: "export", ...EXPORT_REQUEST });
    for (const [request, sent] of [
      [{ name: "app", runtimeUrl: undefined, database: undefined }, { name: "app" }],
      [
        { name: "app", runtimeUrl },
        { name: "app", runtimeUrl },
      ],
      [
        { name: "app", database: "sqlite" },
        { name: "app", database: "sqlite" },
      ],
    ] as const) {
      const { link, requests, close } = answeringLink(reply);
      try {
        expect((await exportOverLink(link, request)).ok).toBe(true);
        expect(requests).toEqual([
          { protocol: "project-control", revision: 12, method: "export", ...sent },
        ]);
      } finally {
        close();
      }
    }
  });

  it("marks an archive cut by the service process's end as interrupted, never as a smaller tree", async () => {
    const reply = await serverReply({ method: "export", ...EXPORT_REQUEST });
    for (const cut of [10, reply.byteLength - 5]) {
      const { link, close } = answeringLink(reply, { cut });
      try {
        expect(await exportOverLink(link, EXPORT_REQUEST)).toMatchObject({
          ok: false,
          code: "KST_CONTROL_PROTOCOL_INVALID",
          interrupted: true,
          message: expect.stringContaining("incomplete-stream"),
        });
      } finally {
        close();
      }
    }
  });

  it("refuses an archive whose bytes differ from its end line's digest", async () => {
    const reply = await serverReply({ method: "export", ...EXPORT_REQUEST });
    const tampered = reply.slice();
    const at = new TextDecoder().decode(tampered).indexOf("export default");
    tampered[at] = "E".charCodeAt(0);
    const { link, close } = answeringLink(tampered);
    try {
      const result = await exportOverLink(link, EXPORT_REQUEST);
      expect(result).toMatchObject({
        ok: false,
        code: "KST_CONTROL_PROTOCOL_INVALID",
        message: expect.stringContaining("digest"),
      });
      expect(result).not.toHaveProperty("interrupted");
    } finally {
      close();
    }
  });

  it.each([
    [
      "a file whose bytes differ from its manifest",
      tree(new TextEncoder().encode("export default () => 1;\n")),
      "differ at src/App.tsx",
    ],
    [
      "a manifest naming another accepted head",
      tree(APP, {
        acceptedRevisionId: REVISION,
        acceptedRecordId: `aprr3_b3:${"3".repeat(32)}` as const,
      }),
      "another accepted head",
    ],
    ["a file its manifest records missing", tree().slice(0, 1), "no src/App.tsx"],
  ])(
    "refuses %s with KST_EJECT_INTEGRITY_FAILED, though the stream itself is complete",
    async (_label, files, detail) => {
      const reply = await serverReply(
        { method: "export", ...EXPORT_REQUEST },
        {
          status: async () => PROJECT_FOUNDATION_STATUS,
          exportProject: async () => ({
            outcome: "exported",
            acceptedRevisionId: REVISION,
            acceptedRecordId: RECORD,
            files: fileStream(files),
          }),
        },
      );
      const { link, close } = answeringLink(reply);
      try {
        expect(await exportOverLink(link, EXPORT_REQUEST)).toMatchObject({
          ok: false,
          code: "KST_EJECT_INTEGRITY_FAILED",
          message: expect.stringContaining(detail),
        });
      } finally {
        close();
      }
    },
  );

  it("refuses bytes after an error reply as an incomplete stream", async () => {
    const reply = await serverReply({
      method: "export",
      name: "app",
      // An invalid export request: the configuration flag is only ever `true`.
      karstConfig: false,
    });
    const { link, close } = answeringLink(new Uint8Array([...reply, ...FILES[1]!.bytes]));
    try {
      expect(await exportOverLink(link, EXPORT_REQUEST)).toMatchObject({
        ok: false,
        code: "KST_CONTROL_PROTOCOL_INVALID",
        message: expect.stringContaining("incomplete-stream"),
      });
    } finally {
      close();
    }
  });

  it("inspects while the service process is starting: starting, not a wait", async () => {
    const ready = new Promise<ControlProtocolHandler>(() => undefined);
    const reply = await serverReply({ method: "inspect" }, { ready });
    const { link, close } = answeringLink(reply);
    try {
      expect(await inspectOverLink(link)).toEqual({ ok: true, service: "starting" });
    } finally {
      close();
    }
  });

  it("returns the service process's coded refusal of the request", async () => {
    const reply = await serverReply({
      method: "export",
      name: "app",
      // An invalid export request: the configuration flag is only ever `true`.
      karstConfig: false,
    });
    const { link, close } = answeringLink(reply);
    try {
      expect(await exportOverLink(link, EXPORT_REQUEST)).toMatchObject({
        ok: false,
        code: "KST_CONTROL_PROTOCOL_INVALID",
        message: expect.stringContaining("invalid-shape"),
      });
    } finally {
      close();
    }
  });

  it("returns an authoring stop's refusal with its reason", async () => {
    const reply = await serverReply(
      { method: "inspect" },
      {
        status: async () => {
          throw authoringUnavailable("restarting", "the service restarts");
        },
      },
    );
    const { link, close } = answeringLink(reply);
    try {
      expect(await inspectOverLink(link)).toEqual({
        ok: false,
        code: "KST_AUTHORING_STOPPED",
        message: "KST_AUTHORING_STOPPED: project control refused (reason=restarting)",
        reason: "restarting",
      });
    } finally {
      close();
    }
  });

  it("inspects: the service process's control status", async () => {
    const reply = await serverReply({ method: "inspect" });
    const { link, close } = answeringLink(reply);
    try {
      expect(await inspectOverLink(link)).toEqual({
        ok: true,
        service: "running",
        status: JSON.parse(JSON.stringify(PROJECT_FOUNDATION_STATUS)),
      });
    } finally {
      close();
    }
  });
});
