import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";

import {
  createEmblaCarousel,
  sameEmblaOptions,
  type EmblaLiveOptions,
} from "../src/solid/lib/embla-carousel";

type FakeInstance = {
  root: unknown;
  options: unknown;
  reInit: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
};
const instances = vi.hoisted(() => [] as FakeInstance[]);
vi.mock("embla-carousel", () => ({
  default: (root: unknown, options: unknown) => {
    const instance = { root, options, reInit: vi.fn(), destroy: vi.fn() };
    instances.push(instance);
    return instance;
  },
}));
afterEach(() => {
  instances.splice(0);
});

test("one instance per viewport node, destroyed on node change and disposal", () => {
  const first = {} as HTMLElement,
    second = {} as HTMLElement;
  let ref!: (node: HTMLElement) => void, api!: () => unknown, dispose!: () => void;
  createRoot((done) => {
    dispose = done;
    [ref, api] = createEmblaCarousel(
      () => ({ loop: false }),
      () => 2,
    );
  });
  flush();
  expect(instances).toHaveLength(0);
  ref(first);
  flush();
  expect(instances).toMatchObject([{ root: first, options: { loop: false, startIndex: 2 } }]);
  expect(api()).toBe(instances[0]);
  ref(second);
  flush();
  expect(instances[0]!.destroy).toHaveBeenCalledTimes(1);
  expect(instances[1]!.root).toBe(second);
  expect(api()).toBe(instances[1]);
  dispose();
  expect(instances[1]!.destroy).toHaveBeenCalledTimes(1);
});

test("changed options reinitialize the live instance; equal options and startIndex do not", () => {
  const [loop, setLoop] = createSignal(false);
  const [start, setStart] = createSignal(0);
  let ref!: (node: HTMLElement) => void, dispose!: () => void;
  createRoot((done) => {
    dispose = done;
    [ref] = createEmblaCarousel(() => ({ align: "start", loop: loop() }), start);
  });
  ref({} as HTMLElement);
  flush();
  const instance = instances[0]!;
  expect(instance.reInit).not.toHaveBeenCalled();
  setLoop(false);
  setStart(3);
  flush();
  expect(instance.reInit).not.toHaveBeenCalled();
  setLoop(true);
  flush();
  expect(instance.reInit).toHaveBeenCalledExactlyOnceWith({ align: "start", loop: true });
  expect(instances).toHaveLength(1);
  dispose();
});

test("options compare key by key", () => {
  const options: EmblaLiveOptions = { align: "start", loop: true };
  expect(sameEmblaOptions(options, { loop: true, align: "start" })).toBe(true);
  expect(sameEmblaOptions(options, { align: "start" })).toBe(false);
  expect(sameEmblaOptions(options, { align: "start", loop: false })).toBe(false);
});
