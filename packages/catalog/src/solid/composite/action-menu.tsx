import type { JSX } from "@solidjs/web";
import { For, Show, action, createContext, createSignal, onCleanup, useContext } from "solid-js";
import EllipsisIcon from "@lucide/solid/icons/ellipsis";

import { TOP_LAYER } from "../lib/utils";
import { Button, type ButtonProps } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { ActionFailure } from "./action-failure";
import { createActionRun } from "./confirm-dialog";

/** One value a submenu offers: the stored value and its text. */
type ActionMenuChoice = { readonly value: string; readonly label: string };

/** A submenu's radio items, the current value checked; picking another calls `onChoose`. */
type ActionMenuChoices = {
  readonly choices: () => readonly ActionMenuChoice[];
  readonly value: () => string | undefined;
  readonly onChoose: (value: string) => void;
};

/**
 * One item an action registers with its enclosing ActionMenu: an item that runs `onSelect`, or,
 * with `choices`, a submenu named by `content` holding radio items.
 */
type ActionMenuEntry = {
  /** The item's text. Read when the menu opens, so it may change. */
  readonly content: () => JSX.Element;
  /** A destructive item sits last, after a separator, in danger text. */
  readonly destructive?: boolean;
  readonly disabled?: () => boolean;
} & ({ readonly onSelect: () => void; readonly choices?: undefined } | ActionMenuChoices);

// The menu's placement, below the trigger at its end. Joined, because the catalog's style scan reads
// the literal as a Tailwind inset class.
const END_BELOW = ["bottom", "end"].join("-") as Parameters<typeof DropdownMenu>[0]["placement"];

// A removing item: danger text and icon, a danger tint on focus.
const DANGER_ITEM =
  "text-destructive focus:bg-destructive/12 focus:text-destructive [&>svg]:text-destructive focus:[&>svg]:text-destructive dark:text-tag-red-foreground dark:focus:bg-destructive/16 dark:focus:text-tag-red-foreground";

const ActionMenuContext = createContext<((entry: ActionMenuEntry) => void) | null>(null);

/**
 * Inside an ActionMenu, registers `entry` as one of its items for the caller's lifetime and returns
 * true; the caller then renders no trigger of its own, only what must outlive the menu (its dialog).
 * Outside one it returns false.
 */
function useActionMenuEntry(entry: ActionMenuEntry): boolean {
  const add = useContext(ActionMenuContext);
  if (add === null) return false;
  add(entry);
  return true;
}

type ActionMenuProps = {
  /** Names the trigger for assistive technology and in its tooltip. Defaults to "Actions". */
  readonly label?: string;
  /**
   * Actions that become its items: ConfirmedAction, ConfirmedUpload, CreateRecordForm's or a
   * RecordFormButton's button, ActionButton, and ChoiceAction as a submenu. Without items it shows
   * nothing.
   */
  readonly children?: JSX.Element;
  /** Items before the children's, in order, such as a board card's moves; a destructive one still goes last. */
  readonly leading?: readonly ActionMenuEntry[];
};

// A quiet ghost "⋯" square at the row's end opening a menu below it, aligned to its end, the
// removing item last after a separator in danger text. An item's dialog lives outside the menu:
// each action stays mounted here, renders its dialog, and
// hands the menu only its item, so closing the menu does not close what an item opened.
/** A "⋯" menu holding a row's or record's actions, each shown as one item. */
const ActionMenu = (props: ActionMenuProps): JSX.Element => {
  const [entries, setEntries] = createSignal<readonly ActionMenuEntry[]>([], {
    // Actions register while their component bodies run.
    ownedWrite: true,
  });
  const add = (entry: ActionMenuEntry): void => {
    setEntries((list) => [...list, entry]);
    onCleanup(() => setEntries((list) => list.filter((item) => item !== entry)));
  };
  const all = () => [...(props.leading ?? []), ...entries()];
  const plain = () => all().filter((entry) => entry.destructive !== true);
  const destructive = () => all().filter((entry) => entry.destructive === true);
  const item = (entry: ActionMenuEntry) =>
    entry.choices === undefined ? (
      <DropdownMenuItem
        class={entry.destructive === true ? DANGER_ITEM : undefined}
        data-variant={entry.destructive === true ? "destructive" : undefined}
        disabled={entry.disabled?.() ?? false}
        onSelect={() => entry.onSelect()}
      >
        {entry.content()}
      </DropdownMenuItem>
    ) : (
      <DropdownMenuSub overlap>
        <DropdownMenuSubTrigger disabled={entry.disabled?.() ?? false}>
          {entry.content()}
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent class="min-w-40" {...TOP_LAYER}>
            <ChoiceItems {...entry} />
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
    );
  return (
    <span data-slot="action-menu" class="inline-flex">
      <ActionMenuContext value={add}>{props.children}</ActionMenuContext>
      <Show when={all().length > 0}>
        <DropdownMenu placement={END_BELOW}>
          <DropdownMenuTrigger
            as={Button}
            variant="ghost"
            size="icon-sm"
            aria-label={props.label ?? "Actions"}
            class="text-muted-foreground"
          >
            <EllipsisIcon aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent class="min-w-40">
            <For each={plain()}>{item}</For>
            <Show when={plain().length > 0 && destructive().length > 0}>
              <DropdownMenuSeparator />
            </Show>
            <For each={destructive()}>{item}</For>
          </DropdownMenuContent>
        </DropdownMenu>
      </Show>
    </span>
  );
};

/** The radio items of a submenu or of a ChoiceAction's own menu; a pick closes the menu. */
const ChoiceItems = (props: ActionMenuChoices): JSX.Element => (
  // "" checks no choice and keeps the group controlled.
  <DropdownMenuRadioGroup value={props.value() ?? ""}>
    <For each={props.choices()}>
      {(choice) => (
        <DropdownMenuRadioItem
          value={choice.value}
          closeOnSelect
          onSelect={() => {
            if (choice.value !== props.value()) props.onChoose(choice.value);
          }}
        >
          {choice.label}
        </DropdownMenuRadioItem>
      )}
    </For>
  </DropdownMenuRadioGroup>
);

type ChoiceActionProps = {
  /** The submenu's text, such as Status; outside an ActionMenu, the button's. */
  readonly label: string;
  /** The values offered, in order, each with its text. */
  readonly options: readonly ActionMenuChoice[];
  /** The current value, checked; null or undefined checks none. */
  readonly value?: string | null;
  /** Called with a picked value other than the current one; a rejection's message shows beside the trigger. */
  readonly run: (value: string) => Promise<unknown>;
};

/**
 * Sets one value from a fixed list: inside an ActionMenu a submenu "<label> ▸" of radio items with
 * the current value checked, elsewhere a button opening them. A pick of another value runs at once,
 * with no dialog.
 */
const ChoiceAction = (props: ChoiceActionProps): JSX.Element => {
  // The pick is the checked value from the pick while `value` still reads what it read then, so
  // a pick of the old value before the row reloads runs again; any change of `value`, or a failed
  // run, ends it.
  const [held, setHeld] = createSignal<{ readonly picked: string; readonly from: unknown }>();
  const current = (): string | undefined => {
    const hold = held();
    return hold !== undefined && hold.from === props.value
      ? hold.picked
      : (props.value ?? undefined);
  };
  // The run reads the pick from here: a signal write commits only on the next flush.
  let picked = "";
  // The write runs inside a core action, so an exported app's Router refreshes from its answer.
  const write = action(function* (value: string) {
    yield props.run(value);
  });
  const choice = createActionRun(async () => {
    try {
      await write(picked);
    } catch (error) {
      setHeld(undefined);
      throw error;
    }
  });
  const choices: ActionMenuChoices = {
    choices: () => props.options,
    value: current,
    onChoose: (value) => {
      picked = value;
      setHeld({ picked: value, from: props.value });
      void choice.start();
    },
  };
  const inMenu = useActionMenuEntry({
    content: () => props.label,
    disabled: () => choice.pending(),
    ...choices,
  });
  const failure = (
    <Show when={choice.failure()}>{(message) => <ActionFailure message={message()} />}</Show>
  );
  if (inMenu) return failure;
  return (
    <span class="inline-grid max-w-full justify-items-start gap-1.5">
      <DropdownMenu placement={END_BELOW}>
        <DropdownMenuTrigger as={Button} variant="secondary" size="sm" loading={choice.pending()}>
          {props.label}
        </DropdownMenuTrigger>
        <DropdownMenuContent class="min-w-40">
          <ChoiceItems {...choices} />
        </DropdownMenuContent>
      </DropdownMenu>
      {failure}
    </span>
  );
};

type ActionButtonProps = {
  /** The button text, or the item text inside an ActionMenu. */
  readonly children: JSX.Element;
  /** Makes it a link to this URL. */
  readonly href?: string;
  readonly onClick?: () => void;
  /** Defaults to secondary. */
  readonly variant?: ButtonProps["variant"];
  /** Defaults to sm. */
  readonly size?: ButtonProps["size"];
};

/** A button or link that becomes an item when placed inside an ActionMenu. */
const ActionButton = (props: ActionButtonProps): JSX.Element => {
  let link: HTMLAnchorElement | undefined;
  const inMenu = useActionMenuEntry({
    content: () => props.children,
    // The item clicks a link that stays in the page, so the Router handles it as any link.
    onSelect: () => (props.href === undefined ? props.onClick?.() : link?.click()),
  });
  if (inMenu)
    return (
      <Show when={props.href}>
        {(href) => (
          <a ref={link} href={href()} hidden tabindex="-1" aria-hidden="true">
            {props.children}
          </a>
        )}
      </Show>
    );
  return (
    <Show
      when={props.href}
      fallback={
        <Button
          variant={props.variant ?? "secondary"}
          size={props.size ?? "sm"}
          onClick={() => props.onClick?.()}
        >
          {props.children}
        </Button>
      }
    >
      {(href) => (
        <Button
          as="a"
          href={href()}
          variant={props.variant ?? "secondary"}
          size={props.size ?? "sm"}
        >
          {props.children}
        </Button>
      )}
    </Show>
  );
};

export { ActionButton, ActionMenu, ChoiceAction, useActionMenuEntry };
export type {
  ActionButtonProps,
  ActionMenuChoice,
  ActionMenuEntry,
  ActionMenuProps,
  ChoiceActionProps,
};
