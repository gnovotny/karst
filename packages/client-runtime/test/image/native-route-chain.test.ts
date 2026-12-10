// @vitest-environment jsdom
//
// The route a single-flight request names, read from a real Router at the document's location.
import { createRouter } from "@solidjs/router";
import { afterEach, expect, it } from "vitest";
import { ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES } from "@karst/server-operation/query";

import {
  nativeRouteChainOf,
  sendableNativeRouteChain,
  type NativeRouterInstance,
} from "../../src/image/boot.js";

const component = () => document.createTextNode("page");

const router = createRouter({
  routes: [
    { path: "/", component, info: { _$karstRouteId: "home" } },
    {
      path: "/lists/:id",
      component,
      info: { _$karstRouteId: "list" },
      children: [
        { path: "/", component, info: { _$karstRouteId: "list-index" } },
        { path: "/items/:id", component, info: { _$karstRouteId: "item" } },
      ],
    },
    {
      path: "/only/:digits",
      component,
      matchFilters: { digits: /^\d+$/u },
      info: { _$karstRouteId: "filtered" },
    },
    { path: "/unnamed", component },
  ],
}) as unknown as NativeRouterInstance;

const chainAt = (path: string) => {
  window.history.replaceState(null, "", path);
  return nativeRouteChainOf(router);
};

afterEach(() => window.history.replaceState(null, "", "/"));

it("names each level's own params when nested routes share a param name", () => {
  expect(chainAt("/lists/alpha/items/beta")).toEqual([
    { routeId: "list", params: { id: "alpha" } },
    { routeId: "item", params: { id: "beta" } },
  ]);
});

it("reads the location at each call, so a param change is seen at the next capture", () => {
  expect(chainAt("/lists/alpha/items/beta")?.at(-1)?.params).toEqual({ id: "beta" });
  expect(chainAt("/lists/alpha/items/gamma")?.at(-1)?.params).toEqual({ id: "gamma" });
});

it("applies the authored route's filters", () => {
  expect(chainAt("/only/12")).toEqual([{ routeId: "filtered", params: { digits: "12" } }]);
  // The filter refuses the path, and nothing else matches it, so no route is named.
  expect(chainAt("/only/abc")).toBeUndefined();
});

it("names no route when the location matches none, or a level carries no id", () => {
  expect(chainAt("/nowhere")).toBeUndefined();
  expect(chainAt("/unnamed")).toBeUndefined();
});

it("names no route the request header could not carry", () => {
  const params = { id: "x".repeat(ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES) };
  expect(sendableNativeRouteChain([{ routeId: "item", params }])).toBeUndefined();
  expect(sendableNativeRouteChain([{ routeId: "item", params: { id: "x" } }])).toEqual([
    { routeId: "item", params: { id: "x" } },
  ]);
});
