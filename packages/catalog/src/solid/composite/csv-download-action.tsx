import type { JSX } from "@solidjs/web";
import { onCleanup, Show } from "solid-js";

import { Button } from "../ui/button";
import { ActionFailure } from "./action-failure";
import { createActionRun } from "./confirm-dialog";
import { ConfirmedAction } from "./confirmed-action";
import {
  encodeCsvDownload,
  type CsvDownloadColumn,
  type CsvDownloadRow,
  type CsvExportRefusal,
} from "./csv-download";

type CsvDownloadActionProps = {
  /** Button text, and the confirmation title when there is one. */
  readonly label: string;
  /** Description confirmed before loading any data. Omit to download at once on click. */
  readonly confirmation?: string;
  /** Loads complete rows or returns a coded export refusal. */
  readonly rows: () => Promise<readonly CsvDownloadRow[] | CsvExportRefusal>;
  /** Stored row keys and CSV column headers, in output order. */
  readonly columns: readonly CsvDownloadColumn[];
  /** Downloaded file name, including the .csv extension. */
  readonly filename: string;
};

/** Load every admitted row (after an optional confirmation), encode RFC 4180 CSV, and release the URL. */
const CsvDownloadAction = (props: CsvDownloadActionProps): JSX.Element => {
  let live = true;
  onCleanup(() => {
    live = false;
  });
  const download = async (): Promise<void> => {
    const result = await props.rows();
    if (!live) return;
    // The refusal's message is written for the person: it shows as the action's own text.
    if (!Array.isArray(result)) throw new Error((result as CsvExportRefusal).message);
    const url = URL.createObjectURL(
      new Blob([encodeCsvDownload(result, props.columns)], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    try {
      link.href = url;
      link.download = props.filename;
      document.body.appendChild(link);
      link.click();
    } finally {
      link.remove();
      URL.revokeObjectURL(url);
    }
  };
  // Without a confirmation the button downloads at once: loading while the rows load, a refusal
  // inline.
  const now = createActionRun(download);
  return (
    <Show
      when={props.confirmation === undefined}
      fallback={
        <ConfirmedAction label={props.label} confirmation={props.confirmation!} run={download} />
      }
    >
      <div class="inline-grid justify-items-start gap-2">
        <Button variant="secondary" loading={now.pending()} onClick={() => void now.start()}>
          {props.label}
        </Button>
        <Show when={now.failure()}>{(message) => <ActionFailure message={message()} />}</Show>
      </div>
    </Show>
  );
};

export { CsvDownloadAction };
export type { CsvDownloadActionProps };
