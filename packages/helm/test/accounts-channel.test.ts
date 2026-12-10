import { describe, expect, test } from "vitest";
import { HELM_CLIENT_HEADER } from "@karst/chat/binding";
import { parseAccountsCommandV1, type AccountsStatusV1 } from "../src/accounts-protocol";
import {
  createAccountsChannel,
  readAccountsResponse,
  signOut,
} from "../src/panel/accounts-channel";

const STATUS: AccountsStatusV1 = {
  revision: 1,
  outcome: "status",
  callerId: "u1",
  accounts: [
    {
      id: "u1",
      email: "o@example.test",
      name: "",
      role: "admin",
      roles: [],
      createdAt: 1,
      hasLiveSessions: true,
    },
  ],
  invites: [],
  appRoles: [],
};
const coded = (code: string) => ({ code, fault: "user", message: `${code} text` });
const envelope = (code: string) => ({
  revision: 1,
  outcome: "refused",
  diagnostics: [coded(code)],
});
const read = (status: number, body: unknown) =>
  readAccountsResponse("read", status, JSON.stringify(body));

describe("readAccountsResponse", () => {
  test("a 200 status is served; a refusal envelope is refused", () => {
    expect(read(200, STATUS)).toEqual({ kind: "served", value: STATUS });
    expect(read(409, envelope("KST_LAST_ADMIN_REMOVAL"))).toEqual({
      kind: "refused",
      diagnostics: [coded("KST_LAST_ADMIN_REMOVAL")],
    });
  });

  test("the gate's flat coded bodies become typed refusals by their HTTP status", () => {
    for (const [status, code] of [
      [401, "KST_SIGN_IN_REQUIRED"],
      [403, "KST_ROLE_REQUIRED"],
      [503, "KST_ACCOUNT_STORE_UNAVAILABLE"],
    ] as const) {
      expect(read(status, coded(code))).toEqual({ kind: "refused", diagnostics: [coded(code)] });
    }
  });

  test("404 is unavailable", () => {
    expect(readAccountsResponse("read", 404, "")).toEqual({ kind: "unavailable" });
  });

  test("a status or a refusal under the wrong HTTP status, and any other body, is unknown", () => {
    const unknowns = [
      read(500, STATUS),
      read(200, envelope("KST_LAST_ADMIN_REMOVAL")),
      read(502, { error: "bad gateway" }),
      read(403, { code: "KST_ROLE_REQUIRED" }),
      readAccountsResponse("read", 200, "not json"),
      readAccountsResponse("read", 502, "<html>"),
    ];
    for (const reply of unknowns) expect(reply.kind).toBe("unknown");
  });
});

describe("accounts channel", () => {
  const channel = (
    respond: () => Response | Promise<Response>,
    clientId: string | null = "pbc1_t",
  ) => {
    const requests: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    return {
      requests,
      channel: createAccountsChannel({
        clientId: () => clientId,
        fetch: async (url, init) => {
          requests.push({
            url,
            headers: init.headers as Record<string, string>,
            body: JSON.parse(init.body as string) as unknown,
          });
          return respond();
        },
      }),
    };
  };

  test("posts every command in the protocol's shape with the client header", async () => {
    const f = channel(() => Response.json(STATUS));
    await f.channel.status();
    await f.channel.setRole("u2", "author");
    await f.channel.createInvite({ role: null, email: "a@example.test" });
    await f.channel.createInvite({ role: "admin" });
    await f.channel.revokeInvite("i1");
    await f.channel.revokeSessions("u2");
    expect(f.requests.map((request) => request.body)).toEqual([
      { kind: "status" },
      { kind: "set-role", userId: "u2", role: "author" },
      { kind: "create-invite", role: null, email: "a@example.test" },
      { kind: "create-invite", role: "admin" },
      { kind: "revoke-invite", inviteId: "i1" },
      { kind: "revoke-sessions", userId: "u2" },
    ]);
    for (const request of f.requests) {
      expect(parseAccountsCommandV1(request.body)).toEqual(request.body);
      expect(request.url).toBe("/__karst/accounts/commands");
      expect(request.headers[HELM_CLIENT_HEADER]).toBe("pbc1_t");
    }
  });

  test("no client id is unavailable without a request; a thrown fetch is unknown", async () => {
    const none = channel(() => Response.json(STATUS), null);
    expect(await none.channel.status()).toEqual({ kind: "unavailable" });
    expect(none.requests).toEqual([]);
    const down = channel(() => {
      throw new Error("offline");
    });
    expect((await down.channel.status()).kind).toBe("unknown");
  });

  test("an author's status read is a typed 403 refusal", async () => {
    const f = channel(() => Response.json(coded("KST_ROLE_REQUIRED"), { status: 403 }));
    expect(await f.channel.status()).toEqual({
      kind: "refused",
      diagnostics: [coded("KST_ROLE_REQUIRED")],
    });
  });
});

describe("signOut", () => {
  test("posts the auth route with a JSON body; only a 200 counts as signed out", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const result = await signOut(async (url, init) => {
      requests.push({ url, init });
      return Response.json({ success: true });
    });
    expect(result).toEqual({ kind: "signed-out" });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("/__karst/auth/sign-out");
    expect(requests[0]?.init.method).toBe("POST");
    expect(requests[0]?.init.body).toBe("{}");
  });

  test("a store fault keeps the session and names the code", async () => {
    const result = await signOut(async () =>
      Response.json(coded("KST_ACCOUNT_STORE_UNAVAILABLE"), { status: 503 }),
    );
    expect(result).toEqual({
      kind: "failed",
      message: "KST_ACCOUNT_STORE_UNAVAILABLE: KST_ACCOUNT_STORE_UNAVAILABLE text",
    });
  });

  test("an uncoded refusal or no answer is a failure, never a sign-out", async () => {
    expect(await signOut(async () => new Response("<html>", { status: 502 }))).toEqual({
      kind: "failed",
      message: "Sign-out answered HTTP 502.",
    });
    const lost = await signOut(async () => {
      throw new Error("connection lost");
    });
    expect(lost).toEqual({
      kind: "failed",
      message: "You may still be signed in: connection lost",
    });
  });
});
