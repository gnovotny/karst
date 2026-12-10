/** A slot handle shows its definition's Router members (`Router.paths` read through the handle). */
import { expect, test } from "vitest";

import { showSlotDefinitionMembers } from "../../src/image-shared/module-scope-slot";

/** A Router-shaped definition whose `paths` renders under `base`. */
const router = (base: string) =>
  Object.assign(() => undefined, {
    paths: Object.assign((id: number) => `${base}/users/${id}`, { home: `${base}/` }),
    config: { base },
  });

test("a handle reads the current definition's Router members; paths taken once follows a patch", () => {
  let definition: unknown = router("");
  const handle = function Handle() {};
  showSlotDefinitionMembers(handle, () => definition);
  const members = handle as unknown as {
    paths: ((id: number) => string) & { home: string };
    config: { base: string };
  };
  // Taken once, as `export const { paths } = Router` does while its module scope evaluates.
  const { paths } = members;
  expect([paths(1), paths.home, members.config.base]).toEqual(["/users/1", "/", ""]);
  definition = router("/app");
  expect([paths(1), paths.home, members.paths(1), members.config.base]).toEqual([
    "/app/users/1",
    "/app/",
    "/app/users/1",
    "/app",
  ]);
  // Only Router members: the handle keeps its own names and gains no `prototype` forwarder.
  expect(handle.name).toBe("Handle");
  expect(Object.getOwnPropertyDescriptor(handle, "prototype")?.get).toBeUndefined();
  // An assignment replaces the forwarded member on the handle.
  (handle as unknown as { config: string }).config = "mine";
  expect((handle as unknown as { config: string }).config).toBe("mine");
});

test("taking paths reads no definition member, so no Router is built", () => {
  let reads = 0;
  const definition = Object.defineProperty(() => undefined, "paths", {
    get: () => {
      reads += 1;
      return () => "/";
    },
  });
  const handle = function Handle() {};
  showSlotDefinitionMembers(handle, () => definition);
  const { paths } = handle as unknown as { paths: () => string };
  expect(reads).toBe(0);
  expect(paths()).toBe("/");
  expect(reads).toBe(1);
});

test("a frozen handle is left as it is", () => {
  const handle = Object.freeze(function Handle() {});
  expect(() => showSlotDefinitionMembers(handle, () => router(""))).not.toThrow();
  expect(Object.prototype.hasOwnProperty.call(handle, "paths")).toBe(false);
});
