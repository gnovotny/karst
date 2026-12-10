// A tab list whose tabs come and go (the dock's tabs, Connect's sub-tabs) is controlled: its
// `value` is the tab the model puts in front. Kobalte's `Tabs` selects its first registered tab
// whenever `value` names none, and reports that as a change: a tab that appears and is put in front
// in one update (Replays as replays arrive, Chat as a replay starts) has no trigger yet, so Kobalte
// reports the first tab, which would land as the person's choice. `createTabIntent` passes on only
// the changes a person made: those reported in the task of a press, key or focus in the list.

/**
 * The events through which a person selects a tab: pointer, keyboard and focus moves. `focus` does
 * not bubble, but a capture listener on the list hears it before the trigger's own listener.
 */
const INTENT_EVENTS = ["pointerdown", "pointerup", "click", "keydown", "focus"] as const;

/**
 * Bind `ref` to the tab list; wrap the `Tabs` `onChange` in `onChange`. A change reported outside
 * the task of a person's event in the list is dropped: the list then shows `value` again.
 */
export function createTabIntent(): {
  readonly ref: (element: HTMLElement) => void;
  readonly onChange: (handle: (value: string) => void) => (value: string) => void;
} {
  let acting = false;
  const mark = (): void => {
    acting = true;
    // Until the event's task ends: Solid reports a selection in a microtask after the handler.
    setTimeout(() => {
      acting = false;
    }, 0);
  };
  return {
    ref(element: HTMLElement): void {
      for (const type of INTENT_EVENTS) element.addEventListener(type, mark, true);
    },
    onChange:
      (handle: (value: string) => void) =>
      (value: string): void => {
        if (acting) handle(value);
      },
  };
}
