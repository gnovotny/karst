/**
 * Construct sweep: one authored program module exercising the JSX
 * positions the census maps (refs, spreads, textContent, style/class, events,
 * lowercase/namespaced `on*` attributes, SVG/MathML, `prop:`, element claims,
 * literal stateful attributes, fragments)
 * rendered natively and interpreted in the same page. Every step compares the
 * full mount innerHTML, input property values and the per-arm event log.
 *
 * The event log is shared application state. Both arms mount at boot (native
 * first), so the boot log splits in half; later steps mark the acting arm
 * before its action.
 */
import { describe, expect, it } from "vitest";

import { runProgramProbe, type ProgramProbe, type ProbeModule } from "./program-probe/harness";

const BROWSER_TIMEOUT_MS = 120_000;
const ARMS = ["native", "program"] as const;
type Arm = (typeof ARMS)[number];

const KIT_MODULE: ProbeModule = {
  path: "app/kit.tsx",
  source: `import { registerElementClaim } from "@solidjs/web";

export const log: string[] = [];

export function mark(arm: string) {
  log.push("#" + arm);
}

export function record(el: Element, event: string) {
  log.push(event + ":" + el.id);
}

registerElementClaim((el) => {
  log.push("claim:" + el.id + ":" + (el.getAttribute("href") ?? el.getAttribute("action")));
});

function describe(props: Record<string, unknown>): string {
  return Object.keys(props).sort().map((key) => key + "=" + String(props[key])).join(",");
}

export function Tag(props: Record<string, unknown>) {
  return <em class="tag" data-props={describe(props)} />;
}
`,
};

const CONSTRUCTS_SOURCE = `import { createSignal } from "solid-js";
import { log, record, Tag } from "./kit";

function One(props: { n: number }) {
  return <>{props.n}</>;
}

function Many(props: { n: number }) {
  return <><b>{props.n}</b>{props.n}<i>m</i></>;
}

export function Constructs() {
  const [n, setN] = createSignal(1);
  const [boxId, setBoxId] = createSignal("unset");
  let box: HTMLElement | undefined = undefined;
  const attrs = { "data-kind": "static", title: "spread" };
  const dyn = () => ({ "data-n": "" + n(), class: n() % 2 ? "odd" : "even" });
  const tagProps = () => ({ label: "t" + n() });
  const styleText = "color: blue";
  const cls = "fixed";
  const label = "tc";
  const t = "prop-title";
  // A handler attribute takes a binding, not an inline \`function\` (KST_INVALID_JSX_ATTRIBUTE_OR_CHILD).
  const delegatedThis = function () { log.push("this-d:" + this.tagName); };
  const directThis = function () { log.push("this-n:" + this.tagName); };
  return (
    <div id="c">
      <button id="inc" onClick={() => setN(n() + 1)}>inc</button>
      <button id="read-box" onClick={() => setBoxId(box ? box.id : "none")}>box</button>
      <div id="box" ref={box}>{boxId()}</div>
      <p id="fref" ref={(el) => record(el, "ref")}>f</p>
      <p id="sp1" {...attrs} data-extra={n()}>s1</p>
      <p id="sp2" {...dyn()} />
      <Tag {...attrs} extra={n()} />
      <Tag {...tagProps()} />
      <span id="tc1" textContent={"" + n()} />
      <span id="tc2" textContent={label} />
      <span id="st1" style={{ color: "red", "font-size": "2px" }}>a</span>
      <span id="st2" style={styleText}>b</span>
      <span id="st3" style={{ width: n() + "px" }}>c</span>
      <span id="cl1" class={cls}>d</span>
      <span id="cl2" class={n() % 2 ? "odd" : "even"}>e</span>
      <span id="ev" onMouseEnter={(e) => record(e.currentTarget, "enter")}>ev</span>
      <button id="this-d" onClick={delegatedThis}>d</button>
      <button id="this-n" onMouseEnter={directThis}>n</button>
      <span id="lc" onclick="return 1">lc</span>
      <svg viewBox="0 0 10 10"><circle cx={n()} cy="5" r="2" /></svg>
      <math><mi>{n()}</mi></math>
      <input id="pv" prop:value={"p" + n()} />
      <span id="pt" prop:title={t}>pt</span>
      <a id="a1" href="/x">x</a>
      <a id="a2" href={"/n/" + n()}>y</a>
      <form id="f1" action="/go"></form>
      <input id="lit" value="x" checked />
      <select><option selected>o</option></select>
      <textarea value="t" />
      <One n={n()} />
      <Many n={n()} />
    </div>
  );
}
`;

async function settle(probe: ProgramProbe): Promise<void> {
  for (let turn = 0; turn < 2; turn++) {
    await probe.page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }
}

async function snapshot(probe: ProgramProbe, arm: Arm) {
  return {
    html: await probe.html(arm),
    values: await probe.page
      .locator(`#mount-${arm} input, #mount-${arm} textarea`)
      .evaluateAll((nodes) =>
        nodes.map(
          (node) =>
            `${node.id}=${(node as HTMLInputElement).value}:${(node as HTMLInputElement).checked}`,
        ),
      ),
    title: await probe.page
      .locator(`#mount-${arm} #pt`)
      .evaluate((node) => (node as HTMLElement).title),
  };
}

/** Log entries after each `#arm` marker, grouped per arm. */
function byArm(entries: readonly string[]): Record<Arm, string[]> {
  const out: Record<Arm, string[]> = { native: [], program: [] };
  let current: Arm | undefined;
  for (const entry of entries) {
    if (entry === "#native" || entry === "#program") current = entry.slice(1) as Arm;
    else if (current !== undefined) out[current].push(`${entry}`);
  }
  return out;
}

const ACTIONS: readonly {
  readonly label: string;
  readonly run: (p: ProgramProbe, arm: Arm) => Promise<void>;
}[] = [
  { label: "inc", run: (p, arm) => p.click(arm, "#inc") },
  { label: "read-box", run: (p, arm) => p.click(arm, "#read-box") },
  { label: "inc", run: (p, arm) => p.click(arm, "#inc") },
  {
    label: "enter",
    run: (p, arm) => p.page.locator(`#mount-${arm} #ev`).dispatchEvent("mouseenter"),
  },
  // A `function` handler receives the element as `this`: delegated, then non-delegated.
  { label: "this-d", run: (p, arm) => p.click(arm, "#this-d") },
  {
    label: "this-n",
    run: (p, arm) => p.page.locator(`#mount-${arm} #this-n`).dispatchEvent("mouseenter"),
  },
  { label: "inc", run: (p, arm) => p.click(arm, "#inc") },
];

const ROWS_SOURCE = `import { createSignal, For } from "solid-js";

export function Rows() {
  const [rows, setRows] = createSignal([1, 2]);
  const [tick, setTick] = createSignal(0);
  return (
    <div>
      <button id="add" onClick={() => setRows([...rows(), rows().length + 1])}>add</button>
      <button id="tick" onClick={() => setTick(tick() + 1)}>tick</button>
      <ul>
        <For each={rows()}>
          {(row) => (
            <li class="row" data-static="s"><b>n</b>{row}<i title="t">{tick()}</i><svg viewBox="0 0 1 1"><circle r="1" /></svg>end</li>
          )}
        </For>
      </ul>
    </div>
  );
}
`;

const PRIMITIVE_CHILD_SOURCE = `function Lone() {
  return <>lone</>;
}

export function PrimitiveChild() {
  return <div><b>b</b><Lone /></div>;
}
`;

// Reassigned module bindings: the compiler cannot constant-fold them, so the
// values stay identifiers (a \`const\` literal would be inlined and baked).
const IDENTIFIER_STATIC_SOURCE = `let c = "red";
let v = "typed";

export function retarget(color: string, value: string) {
  c = color;
  v = value;
}

export function Idents() {
  return <div><span style={{ color: c }}>s</span><input value={v} /></div>;
}
`;

// `style={{…}}` / `class={{…}}` literals split per key where
// the installed compiler splits them (f0-donor-census.md §3.4).
const CLASS_STYLE_SOURCE = `import { createSignal } from "solid-js";

const W = "2px";

export function Keys() {
  const [c, setC] = createSignal("red");
  const [w, setW] = createSignal(1);
  const [on, setOn] = createSignal(true);
  const [other, setOther] = createSignal(false);
  return (
    <div id="k">
      <button id="color" onClick={() => setC(c() === "red" ? "blue" : "red")}>c</button>
      <button id="width" onClick={() => setW(w() + 1)}>w</button>
      <button id="on" onClick={() => setOn(!on())}>t</button>
      <button id="other" onClick={() => setOther(!other())}>o</button>
      <span id="s1" style={{ color: c(), width: "1px", height: W, top: undefined }}>a</span>
      <span style={{ color: c(), width: w() + "px" }} id="s2" title="x">b</span>
      <span style="margin: 1px; " id="s3">c</span>
      <span id="c1" class={{ active: on(), fixed: true, gone: false }}>d</span>
      <span id="c2" class={{ a: on(), b: other() }}>e</span>
      <span id="c3" class={["base x", { lit: on() }]}>f</span>
      <span id="c4" class={{ "two words": on() }}>g</span>
    </div>
  );
}
`;

describe("program construct sweep", () => {
  it(
    "refs, spreads, textContent, style/class, events, on* attributes, SVG/MathML, prop:, claims, stateful literals and fragments match native",
    async () => {
      const { observed, errors } = await runProgramProbe({
        appModules: [KIT_MODULE],
        program: { path: "app/constructs.tsx", source: CONSTRUCTS_SOURCE, component: "Constructs" },
        observe: async (probe) => {
          await settle(probe);
          const bootLog = await probe.appValue<string[]>("app/kit.tsx", "log");
          const steps: {
            label: string;
            native: Awaited<ReturnType<typeof snapshot>>;
            program: Awaited<ReturnType<typeof snapshot>>;
          }[] = [
            {
              label: "initial",
              native: await snapshot(probe, "native"),
              program: await snapshot(probe, "program"),
            },
          ];
          for (const action of ACTIONS) {
            for (const arm of ARMS) {
              await probe.callApp("app/kit.tsx", "mark", arm);
              await action.run(probe, arm);
            }
            await settle(probe);
            steps.push({
              label: action.label,
              native: await snapshot(probe, "native"),
              program: await snapshot(probe, "program"),
            });
          }
          const log = await probe.appValue<string[]>("app/kit.tsx", "log");
          return { bootLog, steps, later: byArm(log.slice(bootLog.length)) };
        },
      });

      expect(errors).toEqual([]);
      for (const step of observed.steps) {
        expect({ label: step.label, ...step.program }).toEqual({
          label: step.label,
          ...step.native,
        });
      }
      // Boot: native mounts first, then program; each arm claims and refs alike.
      const half = observed.bootLog.length / 2;
      const bootNative = observed.bootLog.slice(0, half);
      // Claims follow the initial attributes (Solid rc.15): a1 and f1 at the end
      // of their creation statements, a2 as its href effect's last write.
      expect(bootNative).toEqual(["ref:fref", "claim:a1:/x", "claim:f1:/go", "claim:a2:/n/1"]);
      expect(observed.bootLog.slice(half)).toEqual(bootNative);
      // Later: href writes re-claim, non-delegated events fire, and `function` handlers
      // receive their element as `this`.
      expect(observed.later.native).toEqual([
        "claim:a2:/n/2",
        "claim:a2:/n/3",
        "enter:ev",
        "this-d:BUTTON",
        "this-n:BUTTON",
        "claim:a2:/n/4",
      ]);
      expect(observed.later.program).toEqual(observed.later.native);
      const last = observed.steps.at(-1)!.native;
      expect(last.values).toEqual(["pv=p4:false", "lit=x:true", "=t:undefined"]);
      expect(last.title).toBe("prop-title");
      expect(last.html).toContain('<div id="box">box</div>');
    },
    BROWSER_TIMEOUT_MS,
  );

  // Formerly MP-PRIMITIVE-COMPONENT-CHILD: a component returning a string
  // (`<>lone</>` compiles to "lone") arrives as a `static` child with `jsx: true`,
  // so it is inserted between markers as compiled output does, not folded.
  it(
    "a string-returning component as an element child keeps its insert markers",
    async () => {
      const { observed, errors } = await runProgramProbe({
        program: {
          path: "app/primitive.tsx",
          source: PRIMITIVE_CHILD_SOURCE,
          component: "PrimitiveChild",
        },
        observe: async (probe) => ({
          native: await probe.html("native"),
          program: await probe.html("program"),
        }),
      });
      expect(errors).toEqual([]);
      expect(observed.native).toBe("<div><b>b</b><!--$-->lone<!--/--></div>");
      expect(observed.program).toBe(observed.native);
    },
    BROWSER_TIMEOUT_MS,
  );

  async function identifiers() {
    return runProgramProbe({
      program: { path: "app/idents.tsx", source: IDENTIFIER_STATIC_SOURCE, component: "Idents" },
      observe: async (probe) => {
        const read = async (arm: Arm) => ({
          span: await probe.page.locator(`#mount-${arm} span`).evaluate((node) => node.outerHTML),
          html: await probe.html(arm),
          value: await probe.page.locator(`#mount-${arm} input`).inputValue(),
        });
        return { native: await read("native"), program: await read("program") };
      },
    });
  }

  // Static values carry `literal`, so a literal stateful value bakes
  // (`<input value="x">`, see the sweep) while an identifier one (`value={v}`)
  // is a one-shot `setProperty` with no attribute.
  it(
    "identifier-valued style keys and stateful attributes are one-shot writes, not template bakes",
    async () => {
      const { observed, errors } = await identifiers();
      expect(errors).toEqual([]);
      // Compiled: `setStyleProperty(el, "color", c)`.
      expect(observed.native.span).toBe('<span style="color: red;">s</span>');
      expect(observed.program.span).toBe(observed.native.span);
      expect(observed.program.value).toBe("typed");
      expect(observed.native.html).toBe('<div><span style="color: red;">s</span><input></div>');
      expect(observed.program.html).toBe(observed.native.html);
    },
    BROWSER_TIMEOUT_MS,
  );

  // Template cloning: each static skeleton is built once and every
  // later root render clones it, with markup identical to compiled output.
  it(
    "template skeletons are built once and cloned per row, matching native markup",
    async () => {
      const { observed, errors } = await runProgramProbe({
        program: { path: "app/rows.tsx", source: ROWS_SOURCE, component: "Rows" },
        observe: async (probe) => {
          const snapshot = async () => ({
            native: await probe.html("native"),
            program: await probe.html("program"),
            templates: await probe.templates("program"),
          });
          const steps = [await snapshot()];
          for (const button of ["#add", "#add", "#tick"]) {
            for (const arm of ARMS) await probe.click(arm, button);
            await probe.settle();
            steps.push(await snapshot());
          }
          return steps;
        },
      });
      expect(errors).toEqual([]);
      for (const step of observed) expect(step.program).toBe(step.native);
      const [boot, , added, ticked] = observed;
      expect(added!.native).toContain('<li class="row" data-static="s"><b>n</b><!--$-->4<!--/-->');
      expect(ticked!.native).toContain('<i title="t">1</i>');
      // Two skeletons (the root <div> and the row <li>): one clone each render.
      expect(boot!.templates).toEqual({ built: 2, cloned: 3 });
      expect(added!.templates).toEqual({ built: 2, cloned: 5 });
      expect(ticked!.templates).toEqual(added!.templates);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "style/class object members split per key: rendered DOM and per-key writes match native",
    async () => {
      const { observed, errors } = await runProgramProbe({
        program: { path: "app/keys.tsx", source: CLASS_STYLE_SOURCE, component: "Keys" },
        observe: async (probe) => {
          // Every class/style write after boot, per arm: attribute mutations and
          // the per-key APIs compiled output calls (`setStyleProperty` ->
          // `style.setProperty`/`removeProperty`, `classList.toggle`).
          await probe.page.evaluate(() => {
            const writes: Record<string, string[]> = { native: [], program: [] };
            (globalThis as unknown as { __WRITES: typeof writes }).__WRITES = writes;
            const owners = new WeakMap<object, Element>();
            for (const el of document.querySelectorAll("[id]")) {
              owners.set((el as HTMLElement).style, el);
              owners.set(el.classList, el);
            }
            const record = (owner: object, entry: string) => {
              const el = owners.get(owner) ?? (owner instanceof Element ? owner : undefined);
              const arm = el?.closest("#mount-native")
                ? "native"
                : el?.closest("#mount-program")
                  ? "program"
                  : undefined;
              if (el !== undefined && arm !== undefined) writes[arm]!.push(`${el.id}:${entry}`);
            };
            const style = CSSStyleDeclaration.prototype;
            const setProperty = style.setProperty;
            style.setProperty = function (
              this: CSSStyleDeclaration,
              name: string,
              value: string | null,
              priority?: string,
            ) {
              record(this, `style.${name}=${value}`);
              return setProperty.call(this, name, value, priority);
            };
            const removeProperty = style.removeProperty;
            style.removeProperty = function (this: CSSStyleDeclaration, name: string) {
              record(this, `style.${name}-`);
              return removeProperty.call(this, name);
            };
            const tokens = DOMTokenList.prototype;
            const toggle = tokens.toggle;
            tokens.toggle = function (this: DOMTokenList, token: string, force?: boolean) {
              record(this, `class.${token}=${String(force)}`);
              return toggle.call(this, token, force);
            };
            new MutationObserver((records) => {
              for (const mutation of records) record(mutation.target, `@${mutation.attributeName}`);
            }).observe(document.body, {
              subtree: true,
              attributes: true,
              attributeFilter: ["class", "style"],
            });
          });
          const writes = () =>
            probe.page.evaluate(() => {
              const state = (globalThis as unknown as { __WRITES: Record<string, string[]> })
                .__WRITES;
              const out = { native: [...state["native"]!], program: [...state["program"]!] };
              state["native"]!.length = 0;
              state["program"]!.length = 0;
              return out;
            });
          const steps = [
            {
              label: "initial",
              native: await probe.html("native"),
              program: await probe.html("program"),
              writes: await writes(),
            },
          ];
          for (const button of ["#color", "#width", "#on", "#other", "#on", "#color"]) {
            for (const arm of ARMS) await probe.click(arm, button);
            await settle(probe);
            steps.push({
              label: button,
              native: await probe.html("native"),
              program: await probe.html("program"),
              writes: await writes(),
            });
          }
          return steps;
        },
      });
      expect(errors).toEqual([]);
      for (const step of observed) {
        expect({ label: step.label, html: step.program, writes: step.writes.program }).toEqual({
          label: step.label,
          html: step.native,
          writes: step.writes.native,
        });
      }
      const [boot, color, width, on, other] = observed;
      // Compiled layout: inlined style after every other attribute, the static
      // class in the template, split keys written per key.
      expect(boot!.native).toContain(
        '<span id="s1" style="width: 1px; height: 2px; color: red;">a</span>',
      );
      expect(boot!.native).toContain(
        '<span id="s2" title="x" style="color: red; width: 1px;">b</span>',
      );
      expect(boot!.native).toContain('<span id="s3" style="margin:1px;">c</span>');
      expect(boot!.native).toContain('<span id="c1" class="fixed active">d</span>');
      expect(boot!.native).toContain('<span id="c3" class="base x lit">f</span>');
      // One signal write touches only its own key.
      expect(color!.writes.native).toEqual([
        "s1:style.color=blue",
        "s2:style.color=blue",
        "s1:@style",
        "s2:@style",
      ]);
      expect(width!.writes.native).toEqual(["s2:style.width=2px", "s2:@style"]);
      expect(on!.writes.native).toEqual(
        expect.arrayContaining(["c1:class.active=false", "c2:class.a=false", "c3:class.lit=false"]),
      );
      expect(other!.writes.native).toEqual(["c2:class.b=true", "c2:@class"]);
    },
    BROWSER_TIMEOUT_MS,
  );
});
