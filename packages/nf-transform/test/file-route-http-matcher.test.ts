import { describe, expect, test } from "vitest";
import { createAPIMatcher } from "filesystem-routing/api";

import {
  fileRouteHttpMatcherV1,
  type FileRouteHttpMatchableV1,
} from "../src/file-route-http-matcher";
import type { FileRouteHttpMethodV1 } from "../src/native-facts-file-routes";

/** Served paths and their method exports, one route file each. */
const TABLE: readonly (readonly [string, readonly FileRouteHttpMethodV1[]])[] = [
  ["/api/users", ["GET", "POST"]],
  ["/api/users/:id", ["GET", "PUT", "DELETE"]],
  ["/api/users/me", ["HEAD", "GET"]],
  ["/api/items/:id/tags/:tag", ["DELETE", "OPTIONS"]],
  ["/api/files/*rest", ["GET"]],
  ["/api/:a/x", ["GET"]],
  ["/api/:b/y/z", ["PATCH"]],
  ["/api/café", ["GET"]],
  ["/*all", ["PUT"]],
];

const REQUESTS: readonly (readonly [string, string])[] = [
  ["/api/users", "GET"],
  ["/api/users/", "POST"],
  ["/api/users", "HEAD"],
  ["/api/users", "DELETE"],
  ["/api/Users", "GET"],
  ["/api/users/42", "GET"],
  ["/api/users/42", "HEAD"],
  ["/api/users/42/", "DELETE"],
  ["/api/users/a%20b", "PUT"],
  ["/api/users/me", "GET"],
  ["/api/users/me", "HEAD"],
  ["/api/users/me", "PUT"],
  ["/api/items/7/tags/red", "DELETE"],
  ["/api/items/7/tags/red", "OPTIONS"],
  ["/api/items/7/tags", "DELETE"],
  ["/api/files", "GET"],
  ["/api/files/a", "GET"],
  ["/api/files/a/b/c.txt", "GET"],
  ["/api/q/x", "GET"],
  ["/api/q/y/z", "PATCH"],
  ["/api/q/y", "PATCH"],
  ["/api/caf%C3%A9", "GET"],
  ["/api/café", "GET"],
  ["/", "PUT"],
  ["/anything/else", "PUT"],
  ["/anything", "GET"],
];

describe("HTTP method-table matching", () => {
  test("selects the handler and params filesystem-routing 0.5.0 createAPIMatcher selects", () => {
    const entries: (FileRouteHttpMatchableV1 & { readonly tag: string })[] = TABLE.flatMap(
      ([path, methods]) => methods.map((method) => ({ method, path, tag: `${method} ${path}` })),
    );
    const ours = fileRouteHttpMatcherV1(entries);
    const upstream = createAPIMatcher(
      TABLE.map(([path, methods]) => ({
        path,
        ...Object.fromEntries(
          methods.map((method) => [`$${method}`, { tag: `${method} ${path}` }]),
        ),
      })) as never,
    );
    for (const [pathname, method] of REQUESTS) {
      const expected = upstream(pathname, method) as
        | { handler: { tag: string }; params?: Record<string, string> }
        | undefined;
      const actual = ours(pathname, method);
      expect(
        actual.kind === "entry" ? { tag: actual.entry.tag, params: actual.params } : undefined,
        `${method} ${pathname}`,
      ).toEqual(
        expected === undefined
          ? undefined
          : { tag: expected.handler.tag, params: expected.params ?? {} },
      );
    }
  });

  test("tells an unserved method from an unknown path", () => {
    const match = fileRouteHttpMatcherV1([{ method: "GET" as const, path: "/api/users/:id" }]);
    expect(match("/api/users/1", "DELETE")).toEqual({ kind: "method" });
    expect(match("/api/teams/1", "GET")).toEqual({ kind: "none" });
    expect(match("/api/users/1", "HEAD")).toEqual({
      kind: "entry",
      entry: { method: "GET", path: "/api/users/:id" },
      params: { id: "1" },
    });
  });
});
