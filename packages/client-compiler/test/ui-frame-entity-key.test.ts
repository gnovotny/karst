import { describe, expect, test } from "vitest";
import { UI_NATIVE_FRAME_ROOT_ID_V1, uiNativeSlotAddressV1 } from "@karst/atlas";
import { bundleUiRenderer, compileUiProject } from "./ui-render-fixture";

const SOURCES = [
  {
    path: "app/main.tsx",
    source: `import { For } from "solid-js";
    import { Editor } from "./editor";
    export default function App() {
      const rows = (globalThis as { __frameRows: { id: string; name: string }[] }).__frameRows;
      return <For each={rows} keyed={(row) => row.id}>
        {(row) => <Editor item={row()} />}
      </For>;
    }`,
  },
  {
    path: "app/editor.tsx",
    source: `import { createSignal } from "solid-js";
    export function Editor(props: { item: { id: string; name: string } }) {
      const [draft] = createSignal(props.item.name);
      return <button>{draft()}</button>;
    }`,
  },
] as const;

/** Both cases render the same project: compile it once per file. */
let compiledOnce: ReturnType<typeof compileUiProject> | undefined;
const compiledSources = () => (compiledOnce ??= compileUiProject(SOURCES, undefined, true));

describe("keyed native Frame crossing", () => {
  test("the compiled server emitter sends the authored row key and row input on reorder and replacement", async () => {
    const compiled = await compiledSources();
    const slot = compiled.plan.slots[0]!;
    expect(slot.key).toBe("entity");
    const address = uiNativeSlotAddressV1(slot);
    const installation = (await bundleUiRenderer(compiled)).install();
    const render = async (rows: { id: string; name: string }[], version: number) => {
      (globalThis as { __frameRows?: typeof rows }).__frameRows = rows;
      const records: unknown[] = [];
      const outcome = await installation.refreshFrame({
        url: "http://127.0.0.1:4100/",
        target: { kind: "entry" },
        frameId: UI_NATIVE_FRAME_ROOT_ID_V1,
        version,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          async record(record) {
            records.push(record);
          },
        },
        read: () => Promise.reject(new Error("no reads")),
      });
      expect(outcome).toEqual({ kind: "complete" });
      return records.flatMap((record) =>
        Object.keys((record as { r?: object }).r ?? {})
          .filter((key) => key.startsWith("slot:"))
          .map((key) => key.slice("slot:".length)),
      );
    };
    const a = await render(
      [
        { id: "a", name: "A" },
        { id: "b", name: "B" },
      ],
      1,
    );
    const reordered = await render(
      [
        { id: "b", name: "B2" },
        { id: "a", name: "A2" },
      ],
      2,
    );
    const changed = await render(
      [
        { id: "b", name: "B3" },
        { id: "c", name: "C" },
      ],
      3,
    );
    const keys = (records: string[]) => records.map((key) => decodeURIComponent(key));
    expect(keys(a)).toEqual([`${address}#s:a`, `${address}#s:b`]);
    expect(keys(reordered)).toEqual([`${address}#s:b`, `${address}#s:a`]);
    expect(keys(changed)).toEqual([`${address}#s:b`, `${address}#s:c`]);
  }, 180_000);

  test("refuses a row getter that changes identity after the slot key is selected", async () => {
    const compiled = await compiledSources();
    const installation = (await bundleUiRenderer(compiled)).install();
    const rows = [{ id: "a", name: "A" }];
    let reads = 0;
    Object.defineProperty(rows, 0, {
      get() {
        reads += 1;
        return reads === 1 ? { id: "a", name: "A" } : { id: "b", name: "B" };
      },
    });
    (globalThis as { __frameRows?: typeof rows }).__frameRows = rows;
    const records: unknown[] = [];
    const outcome = await installation.refreshFrame({
      url: "http://127.0.0.1:4100/",
      target: { kind: "entry" },
      frameId: UI_NATIVE_FRAME_ROOT_ID_V1,
      version: 1,
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        async record(record) {
          records.push(record);
        },
      },
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(reads).toBeGreaterThan(1);
    expect(outcome).toEqual({ kind: "refused", reason: "worker-failed" });
    expect(
      records.some((record) =>
        Object.keys((record as { r?: object }).r ?? {}).some((key) => key.startsWith("slot:")),
      ),
    ).toBe(false);
  }, 180_000);
});
