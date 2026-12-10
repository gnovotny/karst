// @vitest-environment jsdom
//
// Solid built-ins that reach `wrapAt`'s site branch must render exactly as stock does.
//
// Each case runs twice through the same slot, once with the stock component and once through the
// authored emit `_$at(Component, site, "site")`, and the document is compared after every stage:
// an optional failed first load, a retry through a keyed `Show` that recreates the `Errored` and
// `Loading` boundaries, then an empty result and a two-row result. `Reveal` and `Portal` diverged
// when hoisted into a detached root and are kept in the authored owner tree; `Switch`/`Match`,
// `Repeat` and `Dynamic` stay hoisted and are the controls.
//
// `plain` and `innerBoundary` are ordinary components, the shape of every ecosystem child. The
// retry reclaims their hoisted instance under the new `Loading`, so they prove the instance
// reports to the boundary that currently encloses it rather than the one it was built under.
import { describe, expect, test } from "vitest";
import {
  createComponent,
  createMemo,
  createSignal,
  Errored,
  flush,
  Loading,
  Match,
  Repeat,
  Reveal,
  Show,
  Switch,
  type Component,
} from "solid-js";
import { Dynamic, Portal, render, type JSX } from "@solidjs/web";
import type { SiteRecord, SlotId } from "@karst/atlas";
import { installClientExecution } from "../../src/image/install";

const APP: SlotId = "app/main.tsx#App";
type Rows = readonly string[];
type Kit = {
  at: <C>(component: C, id: string, kind?: "site" | "show" | "for") => C;
};
type Case = (kit: Kit, rows: () => Rows, remaining: () => number) => JSX.Element;

function Box(props: { children?: JSX.Element }) {
  return <div class="box">{props.children}</div>;
}
function Shielded(props: { children?: JSX.Element }) {
  return (
    <Loading fallback={<p>inner</p>}>
      <div class="shielded">{props.children}</div>
    </Loading>
  );
}

const CASES: Record<string, Case> = {
  plain: (k, rows) => {
    const B = k.at(Box, "s11");
    return (
      <B>
        {rows().length === 0 ? "none" : "some"}
        <span>{rows().join(",")}</span>
      </B>
    );
  },
  innerBoundary: (k, rows) => {
    const Sh = k.at(Shielded, "s11");
    return (
      <Sh>
        <span>{rows().join(",")}</span>
      </Sh>
    );
  },
  switchMatch: (k, rows) => {
    const S = k.at(Switch, "s11");
    const M1 = k.at(Match, "s12");
    const M2 = k.at(Match, "s13");
    return (
      <S fallback={<p>one</p>}>
        <M1 when={rows().length === 0}>
          <p>none</p>
        </M1>
        <M2 when={rows().length > 1}>
          <p>many</p>
        </M2>
      </S>
    );
  },
  repeat: (k, rows) => {
    const R = k.at(Repeat, "s11");
    return (
      <ul>
        <R count={rows().length}>{(i: number) => <li>{rows()[i]}</li>}</R>
      </ul>
    );
  },
  dynamic: (k, rows, remaining) => {
    const D = k.at(Dynamic, "s11");
    return <D component={rows().length === 0 ? "i" : "b"}>{remaining()}</D>;
  },
  portal: (k, _rows, remaining) => {
    const P = k.at(Portal, "s11");
    return (
      <P>
        <p class="ported">{remaining()} ported</p>
      </P>
    );
  },
  reveal: (k, rows, remaining) => {
    const Rv = k.at(Reveal, "s11");
    const L1 = k.at(Loading, "s12");
    const L2 = k.at(Loading, "s13");
    return (
      <Rv>
        <L1 fallback={<p>l1</p>}>
          <p>{remaining()}</p>
        </L1>
        <L2 fallback={<p>l2</p>}>
          <p>{rows().join(",")}</p>
        </L2>
      </Rv>
    );
  },
};

const DATA: Record<number, Rows> = { 2: ["a"], 3: [], 4: ["x", "y"] };
const pause = () => new Promise((resolve) => setTimeout(resolve, 40));

async function run(name: string, wrapped: boolean, failFirst: boolean): Promise<string[]> {
  document.body.replaceChildren();
  const store = installClientExecution();
  const site = (id: string): SiteRecord => ({
    id,
    nfId: `n-${id}`,
    decl: APP,
    span: [1, 0, 20, 0],
  });
  const kit: Kit = {
    at: (component, id, kind = "site") =>
      (wrapped
        ? store._$at(component as Component, site(id), kind)
        : component) as typeof component,
  };
  const [version, setVersion] = createSignal(failFirst ? 1 : 2);
  const [attempt, setAttempt] = createSignal(1);
  store._$define(APP, () => {
    const rows = createMemo(() => {
      const v = version();
      return v === 1 ? Promise.reject(new Error("offline")) : Promise.resolve(DATA[v]!);
    });
    const remaining = createMemo(() => rows().length);
    const ShowAt = kit.at(Show, "s1", "show");
    const ErroredAt = kit.at(Errored, "s2");
    const LoadingAt = kit.at(Loading, "s3");
    return (
      <section>
        <ShowAt when={attempt()} keyed>
          {(_attempt: number) => (
            <ErroredAt fallback={<div role="alert">failed</div>}>
              <LoadingAt fallback={<p>loading</p>}>{CASES[name]!(kit, rows, remaining)}</LoadingAt>
            </ErroredAt>
          )}
        </ShowAt>
      </section>
    );
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => createComponent(store._$ref(APP) as Component, {}), host);
  const seen: string[] = [];
  const snap = (label: string) => seen.push(`${label}: ${document.body.innerHTML}`);
  try {
    await pause();
    snap("initial");
    if (failFirst) {
      setVersion(2);
      setAttempt(2);
      flush();
      await pause();
      snap("retry");
    }
    setVersion(3);
    flush();
    await pause();
    snap("empty");
    setVersion(4);
    flush();
    await pause();
    snap("two");
  } catch (error) {
    seen.push(`THROWN ${String(error)}`);
  } finally {
    try {
      dispose();
    } catch {
      /* ignore */
    }
    store.dispose();
  }
  return seen;
}

describe.each(Object.keys(CASES))("site-wrapped %s matches stock", (name) => {
  test.each([true, false])("with a failed first load: %s", async (failFirst) => {
    const stock = await run(name, false, failFirst);
    const wrapped = await run(name, true, failFirst);
    expect(stock.some((line) => line.startsWith("THROWN"))).toBe(false);
    expect(wrapped).toEqual(stock);
  });
});
