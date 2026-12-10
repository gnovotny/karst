import { createSignal, For } from "solid-js";
import { createRouter } from "@solidjs/router";
import { helper } from "./util";
import { Side } from "./side";

export type Row = { name: string };

function own(n: number): string {
  return String(n);
}

export default function App(props: { title: string; rows: Row[]; children?: unknown }) {
  const [count, setCount] = createSignal(0);
  const label = helper(count());
  const config = { size: 2 };
  return (
    <div>
      <section>
        <h1>{props.title}</h1>
        <p>{label} {count()}</p>
        <button onClick={() => {
          // Count one more.
          setCount(count() + 1);
        }}>{own(config.size)}</button>
      </section>
      <em>static</em>
      <ul>
        <For each={props.rows}>{(row) => (
          <li>
            <b>{row.name}</b>
          </li>
        )}</For>
      </ul>
    </div>
  );
}

export const Router = createRouter({
  routes: [
    { path: "/", component: App },
    { path: "/side", component: Side },
  ],
});
