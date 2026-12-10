// Keyboard routing for a Helm picker: a popover whose search field sits over a list of row
// buttons. Each key press is routed by `pickerMove` from where the focus is (the field, or a row)
// to where it goes next; `createPickerKeys` only reads the DOM and applies that move.
//
// The rules: anything typed belongs to the search, even with a row focused; ArrowDown from the
// field enters the rows and the arrows walk them; ArrowUp from the top row goes back to the field;
// Enter in the field, when the picker allows it, chooses the top row by clicking it (a synthetic
// key press would not press a button).

export interface PickerKeys {
  readonly fieldRef: (element: HTMLInputElement) => void;
  readonly listRef: (element: HTMLElement) => void;
  readonly onFieldKeyDown: (event: KeyboardEvent) => void;
  /** For the popover's `onOpenAutoFocus`: the field takes the focus, not the popover. */
  readonly onOpenAutoFocus: (event: Event) => void;
  /**
   * For the popover's `onFocusIn`: a click on the popover's own padding focuses the popover; the
   * focus goes on to the field, so typing still searches.
   */
  readonly onFocusIn: (event: FocusEvent) => void;
}

/** A key press, as routing reads it. */
export interface PickerPress {
  readonly key: string;
  /** Ctrl, Meta or Alt is held: a shortcut, which the picker leaves alone. */
  readonly chord: boolean;
  /** An input method is composing: the key picks its candidate. */
  readonly composing: boolean;
}

/**
 * Where the focus goes. `keepDefault` lets the key's own action run where the focus lands (a
 * character typed on a row lands in the field); `press` clicks the row after focusing it.
 */
export type PickerMove =
  | { readonly to: "field"; readonly keepDefault: boolean }
  | { readonly to: "row"; readonly index: number; readonly press: boolean };

/** Whether a key edits text: a deletion, or exactly one code point that prints. */
function typesText(key: string): boolean {
  if (key === "Backspace" || key === "Delete") return true;
  const single = String.fromCodePoint(key.codePointAt(0) ?? 0) === key;
  return single && !/[\s\p{C}]/u.test(key);
}

/**
 * Routes one key press. `at` is the focused row's index, or -1 for the field; `rows` the number of
 * focusable rows; `chooses` whether Enter in the field chooses the top row now, asked only for Enter. Null leaves
 * the key alone. Space on a row is not text: it presses the row.
 */
export function pickerMove(
  press: PickerPress,
  at: number,
  rows: number,
  chooses: () => boolean,
): PickerMove | null {
  if (at < 0) {
    if (press.composing || rows === 0) return null;
    if (press.key === "ArrowDown") return { to: "row", index: 0, press: false };
    if (press.key === "Enter" && chooses()) return { to: "row", index: 0, press: true };
    return null;
  }
  if (press.chord) return null;
  if (typesText(press.key)) return { to: "field", keepDefault: true };
  switch (press.key) {
    case "ArrowUp":
      return at === 0
        ? { to: "field", keepDefault: false }
        : { to: "row", index: at - 1, press: false };
    case "ArrowDown":
      return { to: "row", index: Math.min(at + 1, rows - 1), press: false };
    default:
      return null;
  }
}

const pressOf = (event: KeyboardEvent): PickerPress => ({
  key: event.key,
  chord: event.ctrlKey || event.metaKey || event.altKey,
  composing: event.isComposing,
});

export function createPickerKeys(options: {
  /** The selector of a row that can take the focus. */
  readonly row: string;
  /** True when Enter in the field chooses the top row. */
  readonly enter?: () => boolean;
}): PickerKeys {
  let field: HTMLInputElement | undefined;
  let rowsNow = (): HTMLElement[] => [];
  const chooses = options.enter ?? ((): boolean => false);

  /** Applies `event`'s move from `at` (-1: the field). */
  const route = (event: KeyboardEvent, at: number, rows: readonly HTMLElement[]): void => {
    if (field === undefined) return;
    const move = pickerMove(pressOf(event), at, rows.length, chooses);
    if (move === null) return;
    if (move.to === "field") {
      // Focus moves before the key's default action, so a typed character lands in the field.
      if (!move.keepDefault) event.preventDefault();
      field.focus();
      return;
    }
    event.preventDefault();
    const row = rows[move.index];
    row?.focus();
    if (move.press) row?.click();
  };
  const onRowKey = (event: KeyboardEvent): void => {
    const rows = rowsNow();
    const at = rows.findIndex((row) => row === event.target);
    if (at >= 0) route(event, at, rows);
  };

  return {
    fieldRef(element) {
      field = element;
    },
    listRef(element) {
      rowsNow = () => [...element.querySelectorAll<HTMLElement>(options.row)];
      element.addEventListener("keydown", onRowKey);
    },
    onFieldKeyDown(event) {
      route(event, -1, rowsNow());
    },
    onOpenAutoFocus(event) {
      if (field === undefined) return;
      event.preventDefault();
      field.focus();
    },
    onFocusIn(event) {
      const popover = event.currentTarget;
      if (popover !== null && event.target === popover) field?.focus();
    },
  };
}
