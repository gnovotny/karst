import { createSignal, createMemo, createEffect } from "solid-js";
const draft = createSignal("");
const valid = createMemo(() => 1);
function save() {
  return draft;
}
const watcher = createEffect(() => {}, () => {});
