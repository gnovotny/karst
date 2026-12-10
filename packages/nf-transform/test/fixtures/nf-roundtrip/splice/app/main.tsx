import { createSignal } from 'solid-js';
import {
  Card,
} from "./card";
import { helper, scale } from "./util";

const items = [
  { label: "Home", href: "/" },
  { label: "About", href: "/about" },
];

const flags = [1, 2];

function tally() {
  const first = helper(1)
  const gone = 9;
  [first].forEach(String);
  return scale(items.length, 2) + scale(flags.length, 3, "flags");
}

export default function App() {
  const [count, setCount] = createSignal(0);
  const label = helper(count());
  if (count() > 1) {
    setCount(0);
  }
  return (
    <div class="x">
      <Card title={label} tone="warm" />
      <Card title="second" size={2} />
      <span>{count() + 1}</span>
      {tally()}
    </div>
  );
}
