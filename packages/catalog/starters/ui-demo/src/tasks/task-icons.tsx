import { Show } from "solid-js"

import { ArrowDown, ArrowRight, ArrowUp, Circle, CircleCheck, CircleOff, CircleQuestionMark, Timer } from "@lucide/solid"

export type TaskIconProps = {
  value: string
  class?: string
}

export function StatusIcon(props: TaskIconProps) {
  return (
    <>
      <Show when={props.value === "backlog"}>
        <CircleQuestionMark class={props.class} />
      </Show>
      <Show when={props.value === "todo"}>
        <Circle class={props.class} />
      </Show>
      <Show when={props.value === "in progress"}>
        <Timer class={props.class} />
      </Show>
      <Show when={props.value === "done"}>
        <CircleCheck class={props.class} />
      </Show>
      <Show when={props.value === "canceled"}>
        <CircleOff class={props.class} />
      </Show>
    </>
  )
}

export function PriorityIcon(props: TaskIconProps) {
  return (
    <>
      <Show when={props.value === "low"}>
        <ArrowDown class={props.class} />
      </Show>
      <Show when={props.value === "medium"}>
        <ArrowRight class={props.class} />
      </Show>
      <Show when={props.value === "high"}>
        <ArrowUp class={props.class} />
      </Show>
    </>
  )
}
