import { describe, expect, test } from "vitest";
import { HELM_CLIENT_HEADER } from "@karst/chat/binding";
import { createAppStylesheetChannel } from "../src/panel/app-stylesheet-channel";
import { applicationDiagnosticsText } from "../src/panel/application-channel";
import { createFilesSourceChannel } from "../src/panel/files-source-channel";
import { createProjectionChannel } from "../src/panel/projection-channel";
import { basisOf, detailOf, graphReply } from "./projection-fixture";

const stale = {
  revision: 1,
  outcome: "refused",
  basis: basisOf(2),
  diagnostics: [{ code: "KST_SOURCE_TARGET_STALE", fault: "user", message: "The basis moved." }],
};
const uncertain = {
  revision: 1,
  outcome: "uncertain",
  diagnostics: [
    { code: "KST_INTERNAL_FAULT", fault: "system", message: "A save has not settled." },
  ],
};
const saved = {
  revision: 1,
  outcome: "saved",
  basis: basisOf(2),
  application: { entries: [{ index: 0, outcome: "changed" }] },
  diagnostics: [],
};
const read = {
  revision: 1,
  outcome: "read",
  basis: basisOf(1),
  result: detailOf("decl:app#App", []),
};
const asked = {
  revision: 1,
  outcome: "confirmation-required",
  basis: basisOf(1),
  diagnostics: [],
  confirmation: {
    operationId: "ati1_b3:op",
    assessmentId: "aa2_b3:a",
    reasons: [],
    misfits: [{ id: "enum/notes/kind/old" }],
    renameQuestions: [{ id: "q1" }],
    renames: {},
  },
};
const write = {
  requestId: "r1",
  basis: basisOf(1),
  operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
} as const;
const address = {
  rosterId: `b3:${"1".repeat(32)}`,
  ref: { container: { kind: "module", modulePath: "src/app.tsx" }, siteId: "s0" },
} as const;
const rebase = { to: basisOf(2), addresses: [address] } as const;
const rebased = {
  revision: 1,
  outcome: "rebased",
  basis: basisOf(2),
  sites: [{ address, outcome: "remove" }],
};

const check = {
  basis: basisOf(1),
  operation: {
    kind: "jsx.move",
    target: "roster:src/app.tsx:s1",
    parent: "roster:src/app.tsx:s0",
    placement: { kind: "first" },
  },
} as const;
const ok = { revision: 1, outcome: "ok", basis: basisOf(1) };

describe("projection channel", () => {
  const channel = (respond: (url: string) => Response, clientId: string | null = "pbc1_test") => {
    const requests: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    return {
      requests,
      channel: createProjectionChannel({
        clientId: () => clientId,
        fetch: async (url, init) => {
          requests.push({
            url,
            headers: init.headers as Record<string, string>,
            body: JSON.parse(init.body as string) as unknown,
          });
          return respond(url);
        },
      }),
    };
  };

  test("each call posts its route's body with the client header", async () => {
    const f = channel((url) =>
      Response.json(
        url.endsWith("/graph")
          ? graphReply(1)
          : url.endsWith("/read")
            ? read
            : url.endsWith("/rebase")
              ? rebased
              : saved,
      ),
    );
    await f.channel.graph();
    await f.channel.read({ node: "decl:app#App", cursor: "ap1_x" });
    await f.channel.write(write);
    expect(await f.channel.rebase(rebase)).toEqual({ kind: "served", value: rebased });
    expect(f.requests.map((request) => [request.url, request.body])).toEqual([
      ["/__karst/application/graph", {}],
      ["/__karst/application/read", { request: { node: "decl:app#App", cursor: "ap1_x" } }],
      ["/__karst/application/write", write],
      ["/__karst/application/rebase", rebase],
    ]);
    expect(f.requests.every((request) => request.headers[HELM_CLIENT_HEADER] === "pbc1_test")).toBe(
      true,
    );
  });

  test("an element and a catalog read post their bodies; each reply is owned for its route", async () => {
    const address = "roster:src/app.tsx:site";
    const facts = {
      revision: 1,
      outcome: "element",
      basis: basisOf(1),
      element: { address: {}, tag: { kind: "intrinsic", tag: "h1" } },
    };
    const listed = {
      revision: 1,
      outcome: "catalog",
      basis: basisOf(1),
      result: { kind: "listed", templates: [], blueprints: [], recipes: [], diagnostics: [] },
    };
    const f = channel((url) => Response.json(url.endsWith("/element") ? facts : listed));
    expect(await f.channel.element(address)).toEqual({ kind: "served", value: facts });
    expect(await f.channel.catalog({ kind: "list" })).toEqual({ kind: "served", value: listed });
    expect(f.requests.map((request) => [request.url, request.body])).toEqual([
      ["/__karst/application/element", { address }],
      ["/__karst/application/catalog", { query: { kind: "list" } }],
    ]);
    // A reply of the other route, or with another key, is not this route's.
    expect(await channel(() => Response.json(listed)).channel.element(address)).toMatchObject({
      kind: "unknown",
    });
    expect(
      await channel(() => Response.json({ ...facts, extra: 1 })).channel.element(address),
    ).toMatchObject({ kind: "unknown" });
    expect(
      await channel(() => Response.json(stale, { status: 409 })).channel.catalog({
        kind: "instance",
        id: "i:x",
      }),
    ).toEqual({ kind: "refused", diagnostics: stale.diagnostics });
  });

  test("a check posts its body; ok is served, and any refusal of it, a 500 included, is refused", async () => {
    const f = channel(() => Response.json(ok));
    expect(await f.channel.check(check)).toEqual({ kind: "served", value: ok });
    expect(f.requests.map((request) => [request.url, request.body])).toEqual([
      ["/__karst/application/check", check],
    ]);
    const capture = {
      revision: 1,
      outcome: "refused",
      basis: basisOf(1),
      diagnostics: [
        {
          code: "KST_EDIT_OPERATION_REFUSED",
          fault: "user",
          message: "The moved element reads row",
          repair: { id: "fix-source-operation", params: { reason: "capture" } },
        },
      ],
    };
    expect(
      await channel(() => Response.json(capture, { status: 409 })).channel.check(check),
    ).toEqual({ kind: "refused", diagnostics: capture.diagnostics });
    // Nothing was saved, so a failed check is not an unknown outcome.
    const fault = {
      revision: 1,
      outcome: "refused",
      diagnostics: [{ code: "KST_INTERNAL_FAULT", fault: "system", message: "boom" }],
    };
    expect(await channel(() => Response.json(fault, { status: 500 })).channel.check(check)).toEqual(
      { kind: "refused", diagnostics: fault.diagnostics },
    );
    // ok is the check's alone and carries exactly its basis; another route's reply is not one.
    for (const reply of [{ ...ok, extra: 1 }, { revision: 1, outcome: "ok" }, saved]) {
      expect(await channel(() => Response.json(reply)).channel.check(check)).toMatchObject({
        kind: "unknown",
      });
    }
    expect(await channel(() => Response.json(ok)).channel.write(write)).toMatchObject({
      kind: "unknown",
    });
  });

  test("a 200 reply is served; a coded refusal is refused; 404 and no client id are unavailable", async () => {
    expect(await channel(() => Response.json(graphReply(1))).channel.graph()).toEqual({
      kind: "served",
      value: graphReply(1),
    });
    expect(await channel(() => Response.json(saved)).channel.write(write)).toEqual({
      kind: "served",
      value: saved,
    });
    expect(await channel(() => Response.json(stale, { status: 409 })).channel.write(write)).toEqual(
      { kind: "refused", diagnostics: stale.diagnostics },
    );
    // A save that asks for confirmation saved nothing: served whole, with what it asks and the operation to confirm.
    expect(await channel(() => Response.json(asked)).channel.write(write)).toEqual({
      kind: "served",
      value: asked,
    });
    expect(await channel(() => new Response("", { status: 404 })).channel.graph()).toEqual({
      kind: "unavailable",
    });
    expect(await channel(() => Response.json(graphReply(1)), null).channel.graph()).toEqual({
      kind: "unavailable",
    });
  });

  test("an uncertain write, a mismatched status or route, a malformed body and a failed fetch are unknown", async () => {
    expect(
      await channel(() => Response.json(uncertain, { status: 409 })).channel.write(write),
    ).toMatchObject({ kind: "unknown", message: expect.stringContaining("has not settled") });
    expect(await channel(() => Response.json(stale)).channel.write(write)).toMatchObject({
      kind: "unknown",
    });
    expect(
      await channel(() => Response.json(saved, { status: 500 })).channel.write(write),
    ).toMatchObject({ kind: "unknown" });
    // A write that failed with 500 may have saved: unknown, so Retry resends the same request. A failed read is only refused.
    const fault = {
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_INTERNAL_FAULT",
          fault: "system",
          message: "The projection route failed: boom",
        },
      ],
    };
    expect(
      await channel(() => Response.json(fault, { status: 500 })).channel.write(write),
    ).toMatchObject({ kind: "unknown", message: expect.stringContaining("boom") });
    expect(await channel(() => Response.json(fault, { status: 500 })).channel.graph()).toEqual({
      kind: "refused",
      diagnostics: fault.diagnostics,
    });
    expect(await channel(() => Response.json(saved)).channel.graph()).toMatchObject({
      kind: "unknown",
    });
    expect(await channel(() => Response.json(saved)).channel.rebase(rebase)).toMatchObject({
      kind: "unknown",
    });
    expect(
      await channel(() => Response.json({ ...rebased, sites: [{ address }] })).channel.rebase(
        rebase,
      ),
    ).toMatchObject({ kind: "unknown" });
    expect(
      await channel(() => Response.json({ ...saved, extra: 1 })).channel.write(write),
    ).toMatchObject({ kind: "unknown" });
    // A confirmation reply is a write's alone, and needs its operation and reasons.
    expect(await channel(() => Response.json(asked)).channel.graph()).toMatchObject({
      kind: "unknown",
    });
    const { operationId: _operation, ...unnamed } = asked.confirmation;
    expect(
      await channel(() => Response.json({ ...asked, confirmation: unnamed })).channel.write(write),
    ).toMatchObject({ kind: "unknown" });
    expect(await channel(() => new Response("not json")).channel.graph()).toMatchObject({
      kind: "unknown",
    });
    const failing = createProjectionChannel({
      clientId: () => "pbc1_test",
      fetch: () => Promise.reject(new Error("offline")),
    });
    expect(await failing.write(write)).toMatchObject({
      kind: "unknown",
      message: expect.stringContaining("offline"),
    });
  });
});

describe("diagnostics text", () => {
  test("names each code once, also when the message already starts with it", () => {
    expect(
      applicationDiagnosticsText([
        {
          code: "KST_EDIT_OPERATION_REFUSED",
          fault: "user",
          message: "KST_EDIT_OPERATION_REFUSED: the moved code reads item.",
        },
        { code: "KST_SOURCE_TARGET_STALE", fault: "user", message: "The basis moved." },
      ]),
    ).toBe(
      "KST_EDIT_OPERATION_REFUSED: the moved code reads item.; KST_SOURCE_TARGET_STALE: The basis moved.",
    );
  });
});

describe("app stylesheet channel", () => {
  const sheet = {
    revision: 1,
    outcome: "stylesheet",
    basis: basisOf(1),
    path: "src/app.css",
    text: '@import "karst/catalog/theme.css";\n',
  };
  const written = { revision: 1, outcome: "saved", basis: basisOf(2), diagnostics: [] };
  const request = {
    requestId: "r1",
    basis: basisOf(1),
    path: "src/app.css",
    text: sheet.text,
    title: "App theme: Default",
  } as const;
  const channel = (respond: () => Response) => {
    const urls: string[] = [];
    return {
      urls,
      channel: createAppStylesheetChannel({
        clientId: () => "pbc1_test",
        fetch: async (url) => {
          urls.push(url);
          return respond();
        },
      }),
    };
  };

  test("a read and a write are served from their own routes", async () => {
    const read = channel(() => Response.json(sheet));
    expect(await read.channel.stylesheet()).toEqual({ kind: "served", value: sheet });
    const write = channel(() => Response.json(written));
    expect(await write.channel.writeStylesheet(request)).toEqual({
      kind: "served",
      value: written,
    });
    expect([...read.urls, ...write.urls]).toEqual([
      "/__karst/application/stylesheet",
      "/__karst/application/stylesheet/write",
    ]);
    expect(await channel(() => Response.json(written)).channel.stylesheet()).toMatchObject({
      kind: "unknown",
    });
  });

  test("a write's 409 is refused and its 500 unknown", async () => {
    expect(
      await channel(() => Response.json(stale, { status: 409 })).channel.writeStylesheet(request),
    ).toEqual({ kind: "refused", diagnostics: stale.diagnostics });
    const fault = {
      revision: 1,
      outcome: "refused",
      diagnostics: [{ code: "KST_INTERNAL_FAULT", fault: "system", message: "boom" }],
    };
    expect(
      await channel(() => Response.json(fault, { status: 500 })).channel.writeStylesheet(request),
    ).toMatchObject({ kind: "unknown" });
  });
});

describe("files source channel", () => {
  const head = { sessionId: "s", walEpoch: 1, seq: 1 };
  const listed = {
    protocolRevision: 2,
    outcome: "listed",
    acceptedHead: head,
    files: [
      {
        path: "src/app.tsx",
        utf8Bytes: 4,
        logicalLines: 1,
        contentHash: "b3:a",
      },
    ],
    diagnostics: { items: [], omittedCount: 0 },
    nextCursor: "c1",
  };
  const read = {
    protocolRevision: 2,
    outcome: "read",
    acceptedHead: head,
    rows: [
      {
        path: "src/app.tsx",
        startLine: 1,
        endLine: 1,
        endOfFile: true,
        text: "x;\n",
        contentHash: "b3:a",
      },
    ],
    diagnostics: { items: [], omittedCount: 0 },
    nextCursor: null,
  };
  const tooLarge = {
    code: "KST_SOURCE_READ_TOO_LARGE",
    fault: "user",
    message: "source read is too large; narrow the requested ranges",
    repair: { id: "narrow-source-read", params: {} },
  };
  const channel = (respond: (url: string) => Response, clientId: string | null = "pbc1_test") => {
    const requests: { url: string; body: unknown }[] = [];
    return {
      requests,
      port: createFilesSourceChannel({
        clientId: () => clientId,
        fetch: async (url, init) => {
          requests.push({
            url,
            body: JSON.parse(init.body as string) as unknown,
          });
          return respond(url);
        },
      }),
    };
  };

  test("list and read post to the source routes and answer the tools' results", async () => {
    const f = channel((url) => Response.json(url.endsWith("/list") ? listed : read));
    expect(await f.port.list({ limit: 200, cursor: "c0" })).toEqual(listed);
    expect(await f.port.read({ path: "src/app.tsx", startLine: 1, lineCount: 1000 })).toEqual(read);
    expect(f.requests).toEqual([
      {
        url: "/__karst/application/source/list",
        body: { limit: 200, cursor: "c0" },
      },
      {
        url: "/__karst/application/source/read",
        body: { path: "src/app.tsx", startLine: 1, lineCount: 1000 },
      },
    ]);
  });

  test("the asset routes answer the listing and one asset's bytes as a Blob, or its refusal", async () => {
    const assets = {
      revision: 1,
      outcome: "assets",
      assets: [
        { path: "public/a.png", byteLength: 3, mimeType: "image/png", contentId: "pa1_b3:a" },
      ],
    };
    const missing = {
      code: "KST_SOURCE_PATH_CONFLICT",
      fault: "user",
      message: "public/b.png is no asset at the accepted head",
      repair: {
        id: "choose-supported-source-path",
        params: { path: "public/b.png", reason: "missing-source" },
      },
    };
    const f = channel((url) =>
      url.endsWith("/assets")
        ? Response.json(assets)
        : f.requests.at(-1)?.body &&
            (f.requests.at(-1)!.body as { path: string }).path === "public/a.png"
          ? new Response(Uint8Array.of(1, 2, 3), { headers: { "content-type": "image/png" } })
          : Response.json(
              { revision: 1, outcome: "refused", diagnostics: [missing] },
              { status: 409 },
            ),
    );
    expect(await f.port.assets()).toEqual(assets);
    const blob = await f.port.asset("public/a.png");
    expect(blob).toBeInstanceOf(Blob);
    expect((blob as Blob).type).toBe("image/png");
    expect(new Uint8Array(await (blob as Blob).arrayBuffer())).toEqual(Uint8Array.of(1, 2, 3));
    expect(await f.port.asset("public/b.png")).toEqual({
      outcome: "refused",
      diagnostics: { items: [missing] },
    });
    expect(f.requests.map((request) => request.url)).toEqual([
      "/__karst/application/source/assets",
      "/__karst/application/source/asset",
      "/__karst/application/source/asset",
    ]);
    await expect(channel(() => new Response("", { status: 404 })).port.asset("x")).rejects.toThrow(
      "This project serves no source",
    );
  });

  test("a refusal answers as the tool's refusal, with its diagnostics", async () => {
    const f = channel(() =>
      Response.json({ revision: 1, outcome: "refused", diagnostics: [tooLarge] }, { status: 409 }),
    );
    expect(await f.port.read({ path: "src/app.tsx" })).toEqual({
      outcome: "refused",
      diagnostics: { items: [tooLarge] },
    });
  });

  test("no service, no client id and an unknown outcome reject with what happened", async () => {
    await expect(channel(() => new Response("", { status: 404 })).port.list({})).rejects.toThrow(
      "This project serves no source",
    );
    await expect(channel(() => Response.json(listed), null).port.list({})).rejects.toThrow(
      "This project serves no source",
    );
    await expect(channel(() => Response.json(read)).port.list({})).rejects.toThrow(
      "Karst's answer could not be read",
    );
  });
});
