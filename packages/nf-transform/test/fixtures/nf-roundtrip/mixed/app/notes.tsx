/** @area-record {"slug":"crm","name":"CRM"} */
/** @area-record {"slug":"notes","parent":"crm"} */

import { createSignal, For, Show } from "solid-js";
import { query } from "@solidjs/router";
import { currentUser } from "karst/auth";
import { countPeople } from "./server";

/** @area notes */

// Loads the notes.
const loadNotes = query(async (id: string) => {
  "use server";
  const user = currentUser();
  return [id, String(await countPeople()), user?.id ?? ""];
}, "notes");

/* A detached block. */

/** Renders one note. */
export function Note(props: { text: string; tag?: string }) {
  return <li class="note">{props.text}</li>;
}

export function Notes(props: { title: string }) {
  const [count, setCount] = createSignal(0);
  let box: HTMLDivElement | undefined;
  return (
    <section {...props} ref={box}>
      {/* heading */}
      <h2 class="title">{props.title} &amp; more</h2>
      <p>
        Count:   {count()}
      </p>
      <button type="button" onClick={() => setCount(count() + 1)}>Add</button>
      <Show when={count() > 2} fallback={<em>few</em>}>
        <strong>many</strong>
      </Show>
      <ul class="list" title="items">
        <For each={["a", "b"]}>{(item) => <Note text={item} />}</For>
      </ul>
      <>
        <span>{loadNotes.key}</span>
        <i title="braces">{"{"}braces{"}"}</i>
      </>
      <div><div><div><span>deep</span></div></div></div>
      <noscript>scripts off</noscript>
      <p>note{/* aside */}</p>
    </section>
  );
}

/** Wraps one child under a spread. */
export function Wrap(props: { rest: Record<string, string> }) {
  return (
    <div {...props.rest}>
      {/* only */}
      <b>w</b>
    </div>
  );
}

export function Strict({ label }: { label: string }) {
  const unused = 1;
  "use strict";
  return <i>{label}</i>;
}
