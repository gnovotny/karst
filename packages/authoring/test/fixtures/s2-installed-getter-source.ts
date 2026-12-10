/** Installed getter-return proof source. `id` is a structural attr, not a custom prop. */
export const S2_INSTALLED_GETTER_SOURCE = `import { createSignal } from "solid-js";
import "./app.css";

export function GetterCell(props: { cell: string; initial: string }) {
  const [draft, setDraft] = createSignal("alpha");
  const [subscribed, setSubscribed] = createSignal("");
  const [cleaned, setCleaned] = createSignal("live");
  function expose() { return draft; }
  const exposed = expose();
  const same = expose() === draft && exposed === draft ? "same" : "wrapper";
  function subscribe(read: () => string) {
    setSubscribed(read());
    return () => {
      setCleaned("cleaned");
    };
  }
  subscribe(expose());
  function update() {
    setDraft(props.initial + "-later");
  }
  function dispose() {
    const unsubscribe = subscribe(expose());
    unsubscribe();
  }
  return (
    <section id={props.cell}>
      <span data-part="identity">{same}</span>
      <span data-part="value">{exposed()}</span>
      <span data-part="subscribed">{subscribed()}</span>
      <span data-part="cleanup">{cleaned()}</span>
      <button data-part="update" onClick={update}>update</button>
      <button data-part="dispose" onClick={dispose}>dispose</button>
    </section>
  );
}

export default function App() {
  return (
    <main id="s2-getter-return">
      <GetterCell cell="cell-a" initial="alpha" />
      <GetterCell cell="cell-b" initial="beta" />
    </main>
  );
}
`;
