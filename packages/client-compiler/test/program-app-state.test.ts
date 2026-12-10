/**
 * Application integration, probe-only rows. Props and
 * callbacks from a native parent stay optional explicit bindings. The
 * shared context/hook, live store, signal and retained-callback rows run on the
 * production boot in `program-gate.test.ts` (rows 2-4).
 */
import { describe, expect, it } from "vitest";

import { runProgramProbe, type ProgramProbe } from "./program-probe/harness";

const BROWSER_TIMEOUT_MS = 120_000;

/** Reads the same selectors from every mount. */
async function readAll(
  probe: ProgramProbe,
  mounts: readonly string[],
  selectors: readonly string[],
): Promise<Record<string, Record<string, string | null>>> {
  const out: Record<string, Record<string, string | null>> = {};
  for (const mount of mounts) {
    out[mount] = {};
    for (const selector of selectors) out[mount][selector] = await probe.text(mount, selector);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Optional props and callbacks
// ---------------------------------------------------------------------------

const PICKER_APP = `import { createSignal } from "solid-js";

const [picked, setPicked] = createSignal("none");
export const pickedValue = () => picked();

export function PickHost(props: { picker: (props: { label?: string; onPick?: (value: string) => void }) => unknown }) {
  const Picker = props.picker;
  const [label, setLabel] = createSignal("first");
  return (
    <div>
      <section id="with">
        <Picker label={label()} onPick={(value) => setPicked(value)} />
      </section>
      <section id="without">
        <Picker />
      </section>
      <button id="relabel" onClick={() => setLabel("second")}>relabel</button>
      <span id="picked">{picked()}</span>
    </div>
  );
}
`;

const PICKER_VIEW = `import { PickHost } from "./picker";

export function Choice(props: { label?: string; onPick?: (value: string) => void }) {
  return (
    <div>
      <button
        class="pick"
        onClick={() => {
          if (props.onPick !== undefined) props.onPick(props.label ?? "default");
        }}
      >
        {props.label ?? "no label"}
      </button>
      <span class="has">{props.onPick === undefined ? "absent" : "present"}</span>
      <span class="keys">{"label" in props ? "label-key" : "no-label-key"}</span>
    </div>
  );
}

export function Root() {
  return <PickHost picker={Choice} />;
}
`;

describe("program probe F2: application integration", () => {
  it(
    "receives optional props and callbacks from a native parent; absent props match native",
    async () => {
      const { observed, errors } = await runProgramProbe({
        appModules: [{ path: "app/picker.tsx", source: PICKER_APP }],
        program: { path: "app/choice.tsx", source: PICKER_VIEW, component: "Root" },
        observe: async (probe) => {
          const selectors = [
            "#with .pick",
            "#with .has",
            "#with .keys",
            "#without .pick",
            "#without .has",
            "#without .keys",
          ];
          const steps: {
            step: string;
            picked: string;
            view: Awaited<ReturnType<typeof readAll>>;
          }[] = [];
          const snap = async (step: string) => {
            await probe.settle();
            steps.push({
              step,
              picked: await probe.callApp<string>("app/picker.tsx", "pickedValue"),
              view: await readAll(probe, ["native", "program"], [...selectors, "#picked"]),
            });
          };
          await snap("initial");
          await probe.click("program", "#with .pick");
          await snap("program pick");
          await probe.click("native", "#relabel");
          await probe.click("program", "#relabel");
          await snap("relabel both parents");
          await probe.click("program", "#with .pick");
          await snap("program pick after relabel");
          await probe.click("program", "#without .pick");
          await probe.click("native", "#without .pick");
          await snap("absent callback clicks");
          return {
            steps,
            entries: await probe.entries("program"),
            nativeHtml: await probe.html("native"),
            programHtml: await probe.html("program"),
          };
        },
      });
      expect(errors).toEqual([]);
      const view = (label: string, picked: string) => ({
        "#with .pick": label,
        "#with .has": "present",
        "#with .keys": "label-key",
        "#without .pick": "no label",
        "#without .has": "absent",
        "#without .keys": "no-label-key",
        "#picked": picked,
      });
      expect(
        observed.steps.map(({ step, picked, view: v }) => ({ step, picked, native: v.native })),
      ).toEqual([
        { step: "initial", picked: "none", native: view("first", "none") },
        // The program button called the native parent's onPick with its live label prop.
        { step: "program pick", picked: "first", native: view("first", "first") },
        // The native parent's signal-backed prop getter is re-read in the program child.
        { step: "relabel both parents", picked: "first", native: view("second", "first") },
        { step: "program pick after relabel", picked: "second", native: view("second", "second") },
        // Without onPick, neither arm's click reaches the application.
        { step: "absent callback clicks", picked: "second", native: view("second", "second") },
      ]);
      for (const { view: v } of observed.steps) expect(v.program).toEqual(v.native);
      expect(observed.programHtml).toBe(observed.nativeHtml);
      // Root renders once as the mount's component; the native parent renders the
      // interpreted Choice twice through its exposed closure, and each of the three
      // program clicks is one more callback entry.
      expect(observed.entries).toMatchObject({ component: 1, callback: 5 });
    },
    BROWSER_TIMEOUT_MS,
  );
});
