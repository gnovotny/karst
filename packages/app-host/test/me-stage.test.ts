// The request boundary's reading of `x-karst-user`. Failures on real request paths are in
// `user-assertion-host.test.ts`.
import { describe, expect, it } from "vitest";

import {
  ANONYMOUS_REQUEST_USER,
  assertedCallerOf,
  assertedSessionOf,
  atRequestSession,
  currentUserOf,
  invocationAccessOf,
  requestUserOf,
  verifiedAssertionUser,
  type CtxMe,
} from "../src/me-stage.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";

const NOW_MS = 1_700_000_000_000;
const signer = createUserAssertionSigner("project-instance");
const verifier = createUserAssertionVerifier(signer.verification);
const now = () => NOW_MS;

describe("requestUserOf", () => {
  it("returns a frozen id-only identity and keeps the exact value that verified", () => {
    const token = signer.mint(
      {
        sub: "user:ada",
        sid: "session-ada",
        name: "Ada",
        email: "ada@example.test",
        platformRole: null,
        roles: [],
      },
      NOW_MS,
    );
    const user = requestUserOf({ "x-karst-user": token }, verifier, now);
    expect(user).toEqual({ me: { id: "user:ada" }, assertion: token });
    expect(Object.isFrozen(user?.me)).toBe(true);
    expect(Object.keys(user!.me!)).toEqual(["id"]);
  });

  it("records the session and roles beside `me`, never on it", () => {
    const token = signer.mint(
      {
        sub: "user:ada",
        sid: "session-ada",
        name: "Ada",
        email: "ada@example.test",
        platformRole: "admin",
        roles: ["accountant"],
      },
      NOW_MS,
    );
    const { me } = requestUserOf({ "x-karst-user": token }, verifier, now)!;
    expect(assertedCallerOf(me)).toEqual({
      id: "user:ada",
      name: "Ada",
      email: "ada@example.test",
      sessionId: "session-ada",
      platformRole: "admin",
      roles: ["accountant"],
    });
    expect(assertedSessionOf(me)).toBe("session-ada");
    expect(JSON.stringify(me)).toBe('{"id":"user:ada"}');
    expect(Object.isFrozen(assertedCallerOf(me))).toBe(true);
  });

  it("a `me` no assertion verified has no caller, so a copy cannot carry roles", () => {
    const token = signer.mint(
      {
        sub: "user:ada",
        sid: "s",
        name: "Ada",
        email: "ada@example.test",
        platformRole: "admin",
        roles: [],
      },
      NOW_MS,
    );
    const me = verifiedAssertionUser(token, verifier, NOW_MS)!;
    expect(assertedCallerOf({ ...me })).toBeNull();
    expect(assertedCallerOf({ id: "user:ada" })).toBeNull();
    expect(assertedCallerOf(null)).toBeNull();
  });

  it("a capture sees a later request's roles when it is the same user", () => {
    const at = (sub: string, roles: readonly string[]): CtxMe =>
      verifiedAssertionUser(
        signer.mint(
          { sub, sid: "s", name: sub, email: `${sub}@example.test`, platformRole: null, roles },
          NOW_MS,
        ),
        verifier,
        NOW_MS,
      )!;
    const captured = at("user:ada", []);
    expect(assertedCallerOf(atRequestSession(captured, at("user:ada", ["staff"])))?.roles).toEqual([
      "staff",
    ]);
    expect(assertedCallerOf(atRequestSession(captured, at("user:bob", ["staff"])))?.roles).toEqual(
      [],
    );
    expect(assertedCallerOf(atRequestSession(captured, null))?.roles).toEqual([]);
  });

  it("is anonymous with no header", () => {
    expect(requestUserOf({}, verifier, now)).toBe(ANONYMOUS_REQUEST_USER);
  });

  it("does not read the header with no key configured", () => {
    expect(requestUserOf({ "x-karst-user": "anything" }, undefined, now)).toBe(
      ANONYMOUS_REQUEST_USER,
    );
  });

  it("is undefined, not anonymous, for a value that does not verify", () => {
    expect(requestUserOf({ "x-karst-user": "forged" }, verifier, now)).toBeUndefined();
    const stale = signer.mint(
      {
        sub: "user:ada",
        sid: "s",
        name: "Ada",
        email: "ada@example.test",
        platformRole: null,
        roles: [],
      },
      NOW_MS - 3_600_000,
    );
    expect(requestUserOf({ "x-karst-user": stale }, verifier, now)).toBeUndefined();
  });
});

describe("currentUserOf", () => {
  const verified = (name: string) =>
    verifiedAssertionUser(
      signer.mint(
        {
          sub: "user:ada",
          sid: "s",
          name,
          email: "ada@example.test",
          platformRole: null,
          roles: [],
        },
        NOW_MS,
      ),
      verifier,
      NOW_MS,
    )!;

  it("projects the three values into a frozen copy, leaving `me` id-only", () => {
    const me = verified("Ada");
    const user = currentUserOf(me);
    expect(user).toEqual({ id: "user:ada", name: "Ada", email: "ada@example.test" });
    expect(Object.isFrozen(user)).toBe(true);
    expect(user).not.toBe(me);
    expect(Object.keys(me)).toEqual(["id"]);
  });

  it("keeps an empty name, answers null signed out, and refuses an unverified `me`", () => {
    expect(currentUserOf(verified(""))).toEqual({
      id: "user:ada",
      name: "",
      email: "ada@example.test",
    });
    expect(currentUserOf(null)).toBeNull();
    expect(() => currentUserOf(Object.freeze({ id: "copied" }))).toThrow(/no verified assertion/u);
  });
});

describe("invocationAccessOf", () => {
  const verified = (platformRole: "author" | "admin" | null, roles: readonly string[]) =>
    verifiedAssertionUser(
      signer.mint(
        { sub: "u", sid: "s", name: "U", email: "u@example.test", platformRole, roles: [...roles] },
        NOW_MS,
      ),
      verifier,
      NOW_MS,
    );

  it.each([
    ["admin", ["admin", "author", "staff"]],
    ["author", ["author", "staff"]],
    [null, ["staff"]],
  ] as const)("flattens platform role %s and the app roles", (platformRole, roles) => {
    expect(invocationAccessOf(verified(platformRole, ["staff"]))).toEqual({
      caller: { id: "u", roles },
      userScopeProgram: false,
    });
  });

  it("answers signed out, carries a user-scope entry, and has no caller for an unverified me", () => {
    expect(invocationAccessOf(null)).toEqual({ caller: null, userScopeProgram: false });
    expect(invocationAccessOf(verified(null, []), true)?.userScopeProgram).toBe(true);
    expect(invocationAccessOf(Object.freeze({ id: "copied" }))).toBeUndefined();
  });
});
