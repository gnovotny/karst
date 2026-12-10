// `photo_search` and `photo_use`: which composition offers them, and what they answer over a fake
// Unsplash. Nothing here reaches Unsplash.
import { afterEach, describe, expect, it, vi } from "vitest";
import { modelToolParametersV1 } from "@karst/authoring-surface/final-authoring-surface";
import { compileAgentPrompt } from "@karst/authoring-surface/agent-prompt-compiler";
import { PHOTO_TOOL_SPECS_V1 } from "@karst/authoring-surface/photo-tools";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import { unsplashPhotoService } from "@karst/os/photo-search";

import { projectionFor } from "../../authoring-surface/src/serving";
import {
  bindProjectAgentComposition,
  compileConversationGrant,
  createProjectAgentCompositionMaterial,
} from "../src/agent-composition.js";
import {
  NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1,
  TERMINAL_CONVERSATION_POLICY_V1,
  conversationPolicyV1,
} from "../src/conversation-policy.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { validateKarstConfiguration } from "../src/definition.js";
import { hostPhotoService, photoToolHandlers } from "../src/photo-tools.js";
import { sourceTargetHostFixture } from "./source-target-host-fixture.js";

const KEY = "test-access-key-never-shown";
const CONTEXT = {
  revision: 1,
  invocationId: "ati1_b3:0123456789abcdef0123456789abcdef",
  transport: "mcp",
} as const satisfies ToolInvocationContextV1;
const SNAPSHOT = {
  revision: 3,
  accepted: {
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
  },
  head: {
    sessionId: "session-1",
    walEpoch: "epoch-1",
    seq: 4,
    projectId: `npr2_b3:${"3".repeat(32)}`,
  },
  derivationContextId: `dc1_b3:${"4".repeat(32)}`,
} as const;
const unused = async (): Promise<never> => {
  throw new Error("unused");
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const row = (id: string) => ({
  id,
  width: 4000,
  height: 3000,
  alt_description: `photo ${id}`,
  user: { name: "Ada", links: { html: "https://unsplash.com/@ada" } },
  urls: { regular: `https://images.unsplash.com/${id}?ixid=ix-${id}&w=1080` },
  links: { download_location: `https://api.unsplash.com/photos/${id}/download?ixid=ix-${id}` },
});

/** The handlers natively: the client over `refuse`, else a fake Unsplash holding `ids`. */
function tools(
  ids: readonly string[],
  refuse: (call: number) => Response | undefined = () => undefined,
) {
  const calls: string[] = [];
  const handlers = photoToolHandlers(
    unsplashPhotoService(KEY, async (request) => {
      const url = new URL(request.url);
      calls.push(url.pathname);
      return (
        refuse(calls.length) ??
        Response.json(url.pathname === "/search/photos" ? { results: ids.map(row) } : { url: "x" })
      );
    }),
  );
  const call = async (name: "photo_search" | "photo_use", args: Record<string, unknown>) => {
    const answer = (await handlers[name](args, CONTEXT)) as {
      outcome: string;
      photos: Record<string, unknown>[];
      diagnostics: { code: string; message: string; repair: { id: string; params: object } }[];
    };
    expect(JSON.stringify(answer)).not.toContain(KEY);
    return answer;
  };
  return { calls, call };
}

describe("the photo tools' roster", () => {
  const compose = (photoSearch: boolean, network: "full" | "allowlist", host = true) =>
    bindProjectAgentComposition(
      createProjectAgentCompositionMaterial({
        configuration: validateKarstConfiguration({
          data: { database: { kind: "sqlite" } },
          agent: { protocols: ["patch", "source-edit"], network },
        }),
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        admissionRuntime: "native",
        servingProjection: projectionFor(undefined),
        photoSearch,
      }),
      {
        sourceTargetHost: { observe: unused, mutate: unused, recover: unused },
        acceptedSource: async () => null,
        ...(host
          ? {
              photoTools: photoToolHandlers(
                unsplashPhotoService(KEY, async () => Response.json({})),
              ),
            }
          : {}),
      },
    );

  it("has them only with the host's photo search and agent.network full", async () => {
    const names = (bound: ReturnType<typeof compose>) =>
      bound.manifest.tools.map((tool) => tool.name).filter((name) => name.startsWith("photo_"));
    expect(names(compose(true, "full"))).toEqual(["photo_search", "photo_use"]);
    for (const [photoSearch, network] of [
      [false, "full"],
      [true, "allowlist"],
      [false, "allowlist"],
    ] as const) {
      const bound = compose(photoSearch, network);
      expect(names(bound)).toEqual([]);
      expect(() => bound.surface.call("photo_search", {}, CONTEXT)).toThrow(TypeError);
    }
    expect(() => compose(true, "full", false)).toThrow("photo tools' host");
  });

  it("serves them to an author's chats, and not to a signed-in non-author's program chat", async () => {
    const bound = compose(true, "full");
    const program = { owner: "program" as const, boundProgram: "sales-dashboard" };
    for (const [binding, served] of [
      [{ policy: TERMINAL_CONVERSATION_POLICY_V1 }, true],
      [{ policy: conversationPolicyV1("standard"), owner: "helm" as const }, true],
      // Also the program chat of a project without accounts.
      [{ ...program, policy: conversationPolicyV1("program") }, true],
      [
        {
          ...program,
          policy: NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1,
          ownerUserId: "user-ada",
        },
        false,
      ],
    ] as const) {
      const grant = compileConversationGrant(bound, binding);
      for (const name of ["photo_search", "photo_use"]) {
        expect(grant.surface.has(name)).toBe(served);
        expect(grant.manifest.tools.some((tool) => tool.name === name)).toBe(served);
        if (!served)
          await expect(grant.surface.call(name, {}, CONTEXT)).rejects.toThrow("does not serve");
      }
    }
  });

  it("natively comes from the service process's UNSPLASH_ACCESS_KEY", () => {
    vi.stubEnv("UNSPLASH_ACCESS_KEY", undefined);
    expect(hostPhotoService(false)).toBeUndefined();
    vi.stubEnv("UNSPLASH_ACCESS_KEY", KEY);
    expect(hostPhotoService(false)).toBeDefined();
    // The browser runtime's comes from its host facts, which this native process lacks.
    expect(hostPhotoService(true)).toBeUndefined();
  });
});

describe("the design topic's Images section", () => {
  const WITH_TOOLS =
    "Use images the user supplied. Without them, when photos would help the page, find them with " +
    "`photo_search` and get each URL from `photo_use`. Show the returned credit and links beside or " +
    "beneath each photo. If photo search is unavailable or finds nothing suitable, design without " +
    "photography, with no empty image boxes. Never write a photo URL from memory: remembered URLs " +
    "show the wrong subject or no longer exist.";
  const WITHOUT =
    "Use images the user supplied. Without usable images, design without photography, with no empty " +
    "image boxes. Never write a photo URL from memory: remembered URLs show the wrong subject or no " +
    "longer exist.";
  const catalog = createProjectCatalogServing();

  function project(
    photoSearch: boolean,
    network: "full" | "allowlist",
    instructionSet: readonly string[] = [],
  ) {
    const owner = sourceTargetHostFixture();
    const guidanceFor = vi.fn(catalog.forGuidance);
    const bound = bindProjectAgentComposition(
      createProjectAgentCompositionMaterial({
        configuration: validateKarstConfiguration({
          data: { database: { kind: "sqlite" } },
          agent: {
            protocols: ["bash", "patch", "source-edit"],
            instructionSet: [...instructionSet],
            network,
          },
        }),
        configurationPath: "/project/karst.config.json",
        clientEnabled: true,
        admissionRuntime: "native",
        servingProjection: catalog.servingProjection,
        guidanceServing: catalog.guidanceServing,
        guidanceFor,
        photoSearch,
      }),
      {
        sourceTargetHost: owner.sourceTargetHost,
        acceptedSource: async () => null,
        photoTools: photoToolHandlers(unsplashPhotoService(KEY, async () => Response.json({}))),
      },
    );
    return { bound, guidanceFor, target: owner.target };
  }

  const program = { owner: "program" as const, boundProgram: "sales-dashboard" };
  const AUTHORS = [
    { policy: TERMINAL_CONVERSATION_POLICY_V1 },
    { policy: conversationPolicyV1("standard"), owner: "helm" as const },
    { ...program, policy: conversationPolicyV1("program") },
  ];
  const NON_AUTHOR = {
    ...program,
    policy: NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1,
    ownerUserId: "user-ada",
  };

  function contextText(bound: ReturnType<typeof project>["bound"], ownerUserId?: string) {
    const { guidanceServing } = bound.guidanceServingFor(bound.instructionSet, ownerUserId);
    const answer = guidanceServing!.serve("design", "Images");
    return "text" in answer ? answer.text : "";
  }

  let invocation = 0;
  /** The text of each place `binding`'s chat can read guidance from, whitespace collapsed. */
  async function read(
    { bound, target }: ReturnType<typeof project>,
    binding: Parameters<typeof compileConversationGrant>[1],
  ) {
    const grant = compileConversationGrant(bound, binding);
    const served = async (args: object) =>
      (
        (await grant.surface.call("get_guidance", { ...args }, CONTEXT)) as {
          value: { text: string };
        }
      ).value.text;
    const bash = JSON.stringify(
      await grant.surface.call(
        "bash",
        { target, script: "cat /guidance/design.md /guidance/design/*.md" },
        {
          ...CONTEXT,
          invocationId: `ati1_b3:${(++invocation).toString(16).padStart(32, "c")}`,
          attachment: { revision: 1, client: "pi", key: "chat" },
        },
      ),
    )
      .replaceAll("\\\\n", " ")
      .replaceAll("\\n", " ");
    const { prompt } = compileAgentPrompt(grant.composedPrompt, {
      snapshot: SNAPSHOT,
      deployment: catalog.servingProjection,
    });
    const texts = {
      section: await served({ topic: "design", section: "Images" }),
      // What context selection quotes to this conversation's agent (`compose-serving.ts`).
      context: contextText(bound, binding.ownerUserId),
      topic: await served({ topic: "design" }),
      bash,
      prompt,
    };
    return Object.fromEntries(
      Object.entries(texts).map(([place, text]) => [place, text.replace(/\s+/gu, " ")]),
    ) as typeof texts;
  }

  const expectText = (texts: Awaited<ReturnType<typeof read>>, held: boolean, inline: boolean) => {
    const [own, other] = held ? [WITH_TOOLS, WITHOUT] : [WITHOUT, WITH_TOOLS];
    for (const [place, text] of Object.entries(texts)) {
      if (place !== "prompt" || inline) expect(text, place).toContain(own);
      expect(text, place).not.toContain(other);
      expect(text, place).not.toContain("photo-tools:");
      if (!held) expect(text, place).not.toContain("photo_search");
    }
  };

  it.each(["default", "prepared"])(
    "on %s, names the tools to exactly the chats that have them",
    async (instructionSet) => {
      const inline = instructionSet === "prepared";
      const selection = inline ? ["prepared"] : [];
      const photos = project(true, "full", selection);
      for (const binding of AUTHORS) expectText(await read(photos, binding), true, inline);
      expectText(await read(photos, NON_AUTHOR), false, inline);
      for (const none of [project(false, "full", selection), project(true, "allowlist", selection)])
        for (const binding of [...AUTHORS, NON_AUTHOR])
          expectText(await read(none, binding), false, inline);
    },
  );

  it("follows a conversation to another instruction set than the project's", async () => {
    const photos = project(true, "full");
    const inline = { instructionSet: ["prepared"] };
    expectText(await read(photos, { ...AUTHORS[1]!, ...inline }), true, true);
    expectText(await read(photos, { ...NON_AUTHOR, ...inline }), false, true);
  });

  it("composes one more guidance on a project with photo search, and none on any other", async () => {
    const photos = project(true, "full");
    expect(photos.guidanceFor).toHaveBeenCalledTimes(1);
    for (const binding of [...AUTHORS, NON_AUTHOR]) await read(photos, binding);
    expect(photos.guidanceFor).toHaveBeenCalledTimes(1);
    const none = project(false, "full");
    for (const binding of [...AUTHORS, NON_AUTHOR]) await read(none, binding);
    expect(none.guidanceFor).not.toHaveBeenCalled();
  });
});

describe("photo_search and photo_use", () => {
  it("returns no image URL from a search, and the URL with both credit links once Unsplash was told", async () => {
    const { calls, call } = tools(["p1", "p2"]);
    const found = await call("photo_search", { query: " red door ", count: 2 });
    expect(found).toEqual({
      revision: 1,
      outcome: "ok",
      photos: ["p1", "p2"].map((id) => ({
        id,
        description: `photo ${id}`,
        width: 4000,
        height: 3000,
        photographer: "Ada",
      })),
      diagnostics: [],
    });
    expect(JSON.stringify(found)).not.toMatch(/https?:/u);
    expect(await call("photo_use", { ids: ["p2", "p2"] })).toEqual({
      revision: 1,
      outcome: "ok",
      photos: [
        {
          id: "p2",
          url: "https://images.unsplash.com/p2?ixid=ix-p2&w=1080",
          photographer: "Ada",
          photographerUrl: "https://unsplash.com/@ada?utm_source=karst&utm_medium=referral",
          unsplashUrl: "https://unsplash.com/?utm_source=karst&utm_medium=referral",
        },
      ],
      diagnostics: [],
    });
    expect(calls).toEqual(["/search/photos", "/photos/p2/download"]);
  });

  it("refuses an id no search returned before any call", async () => {
    const { calls, call } = tools(["p1"]);
    await call("photo_search", { query: "door", count: 1 });
    const refused = await call("photo_use", { ids: ["p1", "from-memory"] });
    expect(refused).toMatchObject({
      outcome: "refused",
      photos: [],
      diagnostics: [
        {
          code: "KST_PHOTO_NOT_FOUND",
          repair: { id: "search-photos-again", params: { ids: ["from-memory"] } },
        },
      ],
    });
    expect(calls).toEqual(["/search/photos"]);
  });

  it("answers a rate limit, a rejected key and an outage as the coded refusal that says to go on", async () => {
    for (const [answer, reason] of [
      [() => new Response("Rate Limit Exceeded", { status: 403 }), "provider-limit"],
      [() => new Response(`bad key ${KEY}`, { status: 401 }), "key-rejected"],
      [() => new Response(KEY, { status: 503 }), "unavailable"],
    ] as const) {
      const { call } = tools(["p1"], answer);
      const refused = await call("photo_search", { query: "door", count: 1 });
      expect(refused).toMatchObject({
        outcome: "refused",
        photos: [],
        diagnostics: [
          {
            code: "KST_PHOTO_SEARCH_UNAVAILABLE",
            message: expect.stringContaining("go on without more photos"),
            repair: { id: "continue-without-photos", params: { reason } },
          },
        ],
      });
    }
  });

  it("returns the photos reported before a limit, and no URL for the rest", async () => {
    // Call 1 searches and 2 reports p1; call 3 meets the limit.
    const { calls, call } = tools(["p1", "p2", "p3"], (number) =>
      number >= 3 ? new Response("", { status: 429 }) : undefined,
    );
    await call("photo_search", { query: "door", count: 3 });
    const answer = await call("photo_use", { ids: ["p1", "p2", "p3"] });
    expect(answer.outcome).toBe("refused");
    expect(answer.photos.map((photo) => photo.id)).toEqual(["p1"]);
    expect(answer.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "KST_PHOTO_SEARCH_UNAVAILABLE",
    ]);
    expect(calls).toHaveLength(3);
  });

  it("refuses malformed arguments without a call", async () => {
    const { calls, call } = tools(["p1"]);
    for (const [name, args] of [
      ["photo_search", { query: "", count: 1 }],
      ["photo_search", { query: "door", count: 11 }],
      ["photo_search", { query: "door", count: 1, page: 2 }],
      ["photo_use", { ids: [] }],
      ["photo_use", { ids: "p1" }],
      ["photo_use", { ids: ["p1"], url: "x" }],
    ] as const)
      expect((await call(name, args)).diagnostics[0]!.code, JSON.stringify(args)).toBe(
        "KST_PROJECT_CHANGE_INVALID",
      );
    expect(calls).toEqual([]);
  });

  it("sends a model schema for each tool", () => {
    for (const spec of PHOTO_TOOL_SPECS_V1)
      expect(Object.keys(modelToolParametersV1(spec.inputSchema))).toContain("properties");
  });
});
