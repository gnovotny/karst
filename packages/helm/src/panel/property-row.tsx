// One property of the Structure inspector and palette: a muted mono name column (names are code),
// the value filling the rest, and an optional "…" menu at the end; a note or a problem may sit
// under the row. The row is 34 px high with an 88 px name column, tints on hover, draws an inset
// 1 px ring while a control in it has focus, and fades to 0.55 when disabled. A field, a choice or a
// switch in the value column has no border of its own.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SwitchControl,
  SwitchLabel,
  SwitchRoot,
  SwitchThumb,
  TextField,
  TextFieldInput,
} from "@karst/catalog";
import { children, Show } from "solid-js";

import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { hasContent } from "./settings-layout";

export function PropertyRow(props: {
  /** The name, or a field that names a new property. */
  readonly name: JSX.Element;
  /** `required`: a `*` in the danger tone; `optional`: a muted `?`. */
  readonly mark?: "required" | "optional" | undefined;
  /** The name's tooltip; the name by default. */
  readonly hint?: string | undefined;
  readonly disabled?: boolean;
  readonly marks?: Readonly<Record<string, string>>;
  /** The end column, such as the row's "…" menu. */
  readonly actions?: JSX.Element;
  /** Under the row, from the value column: a note, a problem or a replacement field. */
  readonly below?: JSX.Element;
  readonly children: JSX.Element;
}): JSX.Element {
  const name = children(() => props.name);
  const below = children(() => props.below);
  const nameText = () => {
    const shown = name();
    return typeof shown === "string" ? shown : undefined;
  };
  return (
    <div class="grid gap-0.5" {...props.marks}>
      <div
        data-disabled={props.disabled ? "" : undefined}
        class="group/property grid min-h-[34px] grid-cols-[88px_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors duration-130 ease-out hover:bg-accent focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring data-[disabled]:opacity-55"
      >
        <span class="truncate font-mono text-muted-foreground" title={props.hint ?? nameText()}>
          {name()}
          <Show when={props.mark === "required"}>
            <span class="text-destructive">*</span>
          </Show>
          <Show when={props.mark === "optional"}>?</Show>
        </span>
        <div class="flex min-w-0 items-center gap-1.5">{props.children}</div>
        <div class="flex items-center">{props.actions}</div>
      </div>
      <Show when={hasContent(below.toArray())}>
        <div class="grid min-w-0 gap-1 pl-26 pr-2 text-xs">{below()}</div>
      </Show>
    </div>
  );
}

/** A `TextFieldInput` in a row's value column: no border, the row draws the focus. */
export const PROPERTY_FIELD_CLASS =
  "h-7 rounded-none border-0 bg-transparent px-0 text-xs font-medium focus-visible:border-0";

/** A text field in a row's value column (`PROPERTY_FIELD_CLASS`), or with `class` another look. */
export function PropertyField(props: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly disabled?: boolean;
  readonly placeholder?: string | undefined;
  readonly mono?: boolean;
  readonly class?: string;
  readonly marks?: Readonly<Record<string, string>>;
  readonly ref?: (element: HTMLInputElement) => void;
  readonly onBlur?: () => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
}): JSX.Element {
  return (
    <TextField
      value={props.value}
      onChange={props.onChange}
      class="min-w-0 flex-1"
      disabled={props.disabled}
    >
      <TextFieldInput
        {...props.marks}
        ref={props.ref}
        aria-label={props.label}
        placeholder={props.placeholder}
        autocomplete="off"
        spellcheck={false}
        class={cn(props.class ?? PROPERTY_FIELD_CLASS, props.mono && "font-mono")}
        onBlur={() => props.onBlur?.()}
        onKeyDown={(event: KeyboardEvent) => props.onKeyDown?.(event)}
      />
    </TextField>
  );
}

/** A choice in a row's value column: the catalog `Select`, its trigger drawn as the value. */
export function PropertySelect<T extends { readonly key: string }>(props: {
  readonly label: string;
  readonly options: readonly T[];
  readonly value: T | null;
  readonly disabled: boolean;
  /** Attributes on the trigger. */
  readonly marks?: Readonly<Record<string, string>>;
  readonly onChange: (option: T | null) => void;
}): JSX.Element {
  return (
    <Select<T>
      options={props.options as T[]}
      optionValue="key"
      optionTextValue="key"
      value={props.value}
      placeholder="Choose…"
      disabled={props.disabled}
      onChange={(option) => props.onChange(option)}
      itemComponent={(item) => <SelectItem item={item.item}>{item.item.rawValue.key}</SelectItem>}
      class="min-w-0 flex-1"
    >
      <SelectTrigger
        {...props.marks}
        aria-label={props.label}
        class="h-7 border-0 bg-transparent px-0 py-0 text-xs font-medium dark:shadow-none enabled:hover:bg-transparent data-[expanded]:bg-transparent [&>svg]:opacity-0 group-hover/property:[&>svg]:opacity-100 focus-visible:[&>svg]:opacity-100 data-[expanded]:[&>svg]:opacity-100"
      >
        <SelectValue<T>>{(state) => state.selectedOption()?.key}</SelectValue>
      </SelectTrigger>
      <SelectContent {...HELM_OVERLAY_MARKS} class="max-h-60 overflow-y-auto" />
    </Select>
  );
}

/** A switch in a row's value column or at a settings row's end, named by `label`. */
export function PropertySwitch(props: {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly marks?: Readonly<Record<string, string>>;
  readonly onChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <SwitchRoot
      {...props.marks}
      checked={props.checked}
      disabled={props.disabled}
      onChange={(checked: boolean) => props.onChange(checked)}
    >
      <SwitchLabel class="sr-only">{props.label}</SwitchLabel>
      <SwitchControl>
        <SwitchThumb />
      </SwitchControl>
    </SwitchRoot>
  );
}

/** A problem in one line, in the danger tone, read out as it shows; `class` places it. */
export function ProblemLine(props: {
  readonly class?: string;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <p class={["break-words text-xs text-destructive", props.class ?? ""]} role="alert">
      {props.children}
    </p>
  );
}
