// The held-start notice in the panel (`../held-start.ts` is its model): the hold rows the shell
// publishes, and for a history-sourced hold the button that sends the repair message.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { createSignal, onCleanup, Show, type Accessor } from "solid-js";
import { Button, Callout } from "@karst/catalog";
import {
  HELD_START_EVENT,
  readHeldStart,
  type HeldStartRowDetail,
} from "@karst/client-runtime/helm-document";
import { HELD_START_REPAIR_LABEL, type HeldRepairLatch, type HeldStartNotice } from "../held-start";
import { withdrawComposerSend } from "./composer";
import { DiagnosticText } from "./diagnostic-text";

const PAGE_HELD_REPAIR = Symbol.for("karst.helm.held-repair.v1");
/** The repair presses of the standing hold (page memory: every panel of the page shares it). */
export function heldRepairLatch(): HeldRepairLatch {
  const holder = globalThis as { [PAGE_HELD_REPAIR]?: HeldRepairLatch };
  return (holder[PAGE_HELD_REPAIR] ??= { value: undefined });
}

/**
 * The page's boot hold rows, followed while the calling owner lives; null without a document.
 * When the hold clears, its presses are forgotten and a repair send no composer took is dropped.
 */
export function createHeldStartRows(): Accessor<readonly HeldStartRowDetail[] | null> {
  if (typeof document === "undefined") return () => null;
  const [rows, setRows] = createSignal(readHeldStart(document), { ownedWrite: true });
  const changed = (): void => {
    const next = readHeldStart(document);
    if (next === null) {
      heldRepairLatch().value = undefined;
      withdrawComposerSend();
    }
    setRows(next);
  };
  document.addEventListener(HELD_START_EVENT, changed);
  onCleanup(() => document.removeEventListener(HELD_START_EVENT, changed));
  return rows;
}

export function HeldStartCallout(props: {
  readonly notice: HeldStartNotice;
  readonly onRepair: () => void;
}): JSX.Element {
  return (
    <Callout role="status" data-helm-held-start="" class="mx-3 my-2">
      <div class="flex flex-col gap-2 text-sm">
        <span class="break-words">{props.notice.text}</span>
        <DiagnosticText diagnostics={props.notice.rows} />
        <Show when={props.notice.repair}>
          <div>
            <Button
              type="button"
              size="sm"
              data-helm-action="repair-held-start"
              onClick={() => props.onRepair()}
            >
              {HELD_START_REPAIR_LABEL}
            </Button>
          </div>
        </Show>
      </div>
    </Callout>
  );
}
