// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/store/recursive-effects.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check
// @new-seam: packages/solid-kernel/README.md

import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  createStore,
  flush,
  snapshot,
  untrack
} from "../../src/index.js";
import { sharedClone } from "./shared-clone.js";

describe("recursive effects", () => {
  it("can track deeply with cloning", () => {
    const [store, setStore] = createStore({ foo: "foo", bar: { baz: "baz" } });

    let called = 0;
    let next: any;

    createRoot(() => {
      createEffect(
        () => {
          next = sharedClone(next, store);
          called++;
        },
        () => {}
      );
    });
    flush();

    setStore(s => {
      s.foo = "1";
    });

    setStore(s => {
      s.bar.baz = "2";
    });

    flush();
    expect(called).toBe(2);
  });

  it("respects untracked", () => {
    const [store, setStore] = createStore({ foo: "foo", bar: { baz: "baz" } });

    let called = 0;
    let next: any;

    createRoot(() => {
      createEffect(
        () => {
          next = sharedClone(next, untrack(() => store).bar);
          called++;
        },
        () => {}
      );
    });
    flush();

    setStore(s => {
      s.foo = "1";
    });

    setStore(s => {
      s.bar.baz = "2";
    });

    setStore(s => {
      s.bar = {
        baz: "3"
      };
    });

    flush();
    expect(called).toBe(2);
  });

  it("supports unwrapped values", () => {
    const [store, setStore] = createStore({ foo: "foo", bar: { baz: "baz" } });

    let called = 0;
    let prev: any;
    let next: any;

    createRoot(() => {
      createEffect(
        () => {
          prev = next;
          next = snapshot(sharedClone(next, store));
          called++;
        },
        () => {}
      );
    });
    flush();

    setStore(s => {
      s.foo = "1";
    });

    setStore(s => {
      s.bar.baz = "2";
    });

    flush();
    expect(next).not.toBe(prev);
    expect(called).toBe(2);
  });

  it("runs parent effects before child effects", () => {
    const [x, setX] = createSignal(0);
    const simpleM = createMemo(() => x());
    let calls = 0;
    createRoot(() => {
      createEffect(
        () => {
          createEffect(
            () => {
              void x();
              calls++;
            },
            () => {}
          );
          void simpleM();
        },
        () => {}
      );
    });
    flush();
    setX(1);
    flush();
    expect(calls).toBe(2);
  });
});
