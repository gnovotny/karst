import { createSignal } from "solid-js";
// #136 ① — module-scope immutable const captured by a lifted read.
// Value capture evaluates `count() * factor`.
const factor = 2;
const [count, setCount] = createSignal(1);

const root = <Text>{count() * factor}</Text>;
