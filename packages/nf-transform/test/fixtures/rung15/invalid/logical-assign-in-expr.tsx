import { createSignal } from "solid-js";
// Invalid: a logical compound assignment inside a lifted read expression is outside ASSIGN_OPS and
// BINARY_OPS; the KST_UNSUPPORTED_SOURCE_FORM fence holds (no new expression power).
export function Card(props: { label: string }) {
  const [n, setN] = createSignal(2);
  return <Text>{n() ||= 2}</Text>;
}
