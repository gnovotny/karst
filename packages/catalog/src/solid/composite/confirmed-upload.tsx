import type { JSX } from "@solidjs/web";
import { createHttpStorageRuntime } from "../storage-runtime.js";
import { action, createSignal, onCleanup, Show } from "solid-js";
import UploadIcon from "@lucide/solid/icons/upload";

import { Button } from "../ui/button";
import { Progress } from "../ui/progress";
import { ActionFailure } from "./action-failure";
import { useActionMenuEntry } from "./action-menu";
import { ConfirmDialog } from "./confirm-dialog";
import { ChosenFile, FileDropZone } from "./file-drop-zone";
import type { RecordBlobValue } from "./record-values";

type ConfirmedUploadProps = {
  /** Upload button text and confirmation dialog title. */
  readonly label: string;
  /** Host-generated text, rendered verbatim. */
  readonly confirmation: string;
  /** Picker hint; the server grant enforces the same admitted types. */
  readonly accept: string;
  /** Calls server code for a one-use grant only after confirmation. */
  readonly grant: () => Promise<string>;
  /** Writes the uploaded whole blob value into the record's blob field. */
  readonly attach: (value: RecordBlobValue) => Promise<unknown>;
  readonly onDone?: () => void;
};

/**
 * Confirms the selected file before minting a grant, uploading bytes and attaching its blob value.
 * Inside an ActionMenu its button is one of the menu's items.
 */
const ConfirmedUpload = (props: ConfirmedUploadProps): JSX.Element => {
  const [open, setOpen] = createSignal(false);
  const [file, setFile] = createSignal<File | undefined>(undefined);
  const [uploading, setUploading] = createSignal(false);
  const [refusal, setRefusal] = createSignal<string | undefined>(undefined);
  const runtime = createHttpStorageRuntime({ fetch: (url, init) => fetch(url, init) });
  let controller: AbortController | undefined;
  onCleanup(() => controller?.abort());
  // The record write runs inside a core action, so an exported app's Router refreshes from its
  // answer; the grant and the upload stay outside it.
  const attach = action(function* (value: RecordBlobValue) {
    yield props.attach(value);
  });
  const run = async (): Promise<void> => {
    const chosen = file();
    if (chosen === undefined) return;
    controller = new AbortController();
    setUploading(true);
    try {
      const value = await runtime.upload({
        grant: () => props.grant(),
        file: chosen,
        signal: controller.signal,
      });
      await attach(value);
    } finally {
      setUploading(false);
    }
  };
  const start = (): void => {
    setFile(undefined);
    setRefusal(undefined);
    setOpen(true);
  };
  const inMenu = useActionMenuEntry({
    content: () => (
      <>
        <UploadIcon aria-hidden="true" />
        {props.label}
      </>
    ),
    onSelect: start,
  });
  return (
    <>
      <Show when={!inMenu}>
        <Button onClick={start}>{props.label}</Button>
      </Show>
      <ConfirmDialog
        open={open()}
        title={props.label}
        description={props.confirmation}
        variant="default"
        confirmDisabled={file() === undefined}
        run={run}
        onClose={() => setOpen(false)}
        onSucceeded={() => props.onDone?.()}
      >
        <Show
          when={file()}
          fallback={
            <FileDropZone
              label={`${props.label} file`}
              accept={props.accept}
              hint={props.accept}
              onFile={(chosen) => {
                setRefusal(undefined);
                setFile(chosen);
              }}
              onRefuse={setRefusal}
            />
          }
        >
          {(chosen) => (
            <ChosenFile
              file={chosen()}
              onRemove={uploading() ? undefined : () => setFile(undefined)}
            />
          )}
        </Show>
        <Show when={refusal()}>{(message) => <ActionFailure message={message()} />}</Show>
        <Show when={uploading()}>
          <Progress indeterminate aria-label="Uploading" />
        </Show>
      </ConfirmDialog>
    </>
  );
};

export { ConfirmedUpload };
export type { ConfirmedUploadProps };
