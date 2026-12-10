// Settings' one confirmation shape: every confirmation in the
// Settings tab is this dialog. It says what happens, offers Cancel and the action; a deleting action
// is destructive. Cancel, Escape and the overlay all answer `onCancel` (Escape and the overlay
// `onDismiss` when given), except while the action runs (`loading`): then the dialog stays open
// until its owner closes it on the reply.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  Button,
} from "@karst/catalog";

export function ConfirmDialog(props: {
  readonly open: boolean;
  readonly title: JSX.Element;
  /** What the action does; block content is fine. */
  readonly description: JSX.Element;
  /** The action button's label. */
  readonly action: JSX.Element;
  /** The cancel button's label; "Cancel" when omitted. Escape and the overlay answer it too, unless `onDismiss` is given. */
  readonly cancel?: JSX.Element;
  /** The action deletes something: destructive styling. */
  readonly destructive?: boolean;
  /** The action runs: its button shows `loading`, and Cancel, Escape and the overlay do nothing. */
  readonly loading?: boolean;
  readonly disabled?: boolean;
  /** `data-page-action` of the action button, for page scripts. */
  readonly actionMark?: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  /** Escape and the overlay: close without answering; absent, they answer `onCancel`. */
  readonly onDismiss?: () => void;
}): JSX.Element {
  return (
    <AlertDialog
      open={props.open}
      onOpenChange={(open: boolean) => {
        if (!open && props.loading !== true) (props.onDismiss ?? props.onCancel)();
      }}
    >
      <AlertDialogContent showCloseButton={false} data-helm-overlay="" data-settings-confirm="">
        <AlertDialogTitle>{props.title}</AlertDialogTitle>
        <AlertDialogDescription as="div" class="space-y-2 text-sm">
          {props.description}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.loading === true}
            onClick={() => props.onCancel()}
          >
            {props.cancel ?? "Cancel"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={props.destructive === true ? "destructive" : "default"}
            disabled={props.disabled}
            loading={props.loading}
            data-page-action={props.actionMark}
            onClick={() => props.onConfirm()}
          >
            {props.action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * `read`, holding its last non-null value: a closing dialog keeps its text while it animates out.
 */
export function held<T>(read: () => T | null): () => T | null {
  let last: T | null = null;
  return () => {
    const value = read();
    if (value !== null) last = value;
    return last;
  };
}
