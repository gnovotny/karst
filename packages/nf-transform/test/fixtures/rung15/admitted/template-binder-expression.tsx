import { createSignal } from "solid-js";
// Solid parity Task 6: a For template binder remains lexical through an
// ordinary component-value property expression.
const [items, setItems] = createSignal([{ n: 1 }]);

const root = (
  <For each={items}>
    {(item) => <Text>{item.n > 0}</Text>}
  </For>
);
