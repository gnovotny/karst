import type { JSX } from "@solidjs/web";
import { For, Show, action, createSignal, onCleanup } from "solid-js";

import { Button } from "../ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { ActionFailure } from "./action-failure";
import { ConfirmDialog } from "./confirm-dialog";
import { ChosenFile, FileDropZone } from "./file-drop-zone";
import {
  CSV_IMPORT_MAX_ROWS,
  csvImportValueText,
  parseCsvImport,
  type CsvImportField,
  type CsvImportRow,
} from "./csv-import";

const PREVIEW_ROWS = 5;

type CsvImportActionProps = {
  /** Button text and the import dialog title. */
  readonly label: string;
  /** Collection name shown in the confirmation, supplied by the host. */
  readonly collection: string;
  /** The existing create-fields table: scalar/enum inputs and fixed values. */
  readonly fields: readonly CsvImportField[];
  /** Called once after confirmation with every parsed row; never called on cancel. */
  readonly run: (rows: readonly CsvImportRow[]) => Promise<{ readonly count: number }>;
  /** Refreshes the caller after a successful confirmed import. */
  readonly onDone?: () => void;
};

// The dialog body after ConfirmedUpload: the drop zone, then the chosen file as a chip with Remove.
// The preview is the catalog Table.
/** Reads and converts CSV in the browser; the server receives only confirmed rows. */
const CsvImportAction = (props: CsvImportActionProps): JSX.Element => {
  const [open, setOpen] = createSignal(false);
  const [file, setFile] = createSignal<File | undefined>(undefined);
  const [rows, setRows] = createSignal<readonly CsvImportRow[]>([]);
  const [failure, setFailure] = createSignal<string | undefined>(undefined);
  let reader: FileReader | undefined;
  // The current read; Remove, another file and closing start a new one, so an older read's
  // result or its abort is dropped.
  let reads = 0;
  let live = true;
  // The write runs inside a core action, so an exported app's Router refreshes from its answer.
  const write = action(function* (imported: readonly CsvImportRow[]) {
    yield props.run(imported);
  });
  onCleanup(() => {
    live = false;
    reader?.abort();
  });
  const clear = (): void => {
    reads += 1;
    reader?.abort();
    setFile(undefined);
    setRows([]);
    setFailure(undefined);
  };

  const choose = async (chosen: File): Promise<void> => {
    clear();
    const read = reads;
    setFile(chosen);
    try {
      const source = await new Promise<string>((resolve, reject) => {
        reader = new FileReader();
        reader.onload = () => resolve(reader!.result as string);
        reader.onerror = () =>
          reject(reader!.error ?? new Error("The CSV file could not be read."));
        reader.onabort = () => reject(new Error("The CSV file read was cancelled."));
        reader.readAsText(chosen);
      });
      if (!live || read !== reads) return;
      setRows(parseCsvImport(source, props.fields));
    } catch (error) {
      if (live && read === reads)
        setFailure(error instanceof Error ? error.message : "The CSV file could not be read.");
    }
  };

  return (
    <>
      <Button
        onClick={() => {
          clear();
          setOpen(true);
        }}
      >
        {props.label}
      </Button>
      <ConfirmDialog
        open={open()}
        title={props.label}
        description={
          rows().length > 0
            ? `Import ${rows().length} rows into ${props.collection}.`
            : `Choose a CSV file to import into ${props.collection}.`
        }
        variant="default"
        confirmDisabled={rows().length === 0}
        run={() => write(rows())}
        onClose={() => {
          setOpen(false);
          clear();
        }}
        onSucceeded={() => props.onDone?.()}
      >
        <Show
          when={file()}
          fallback={
            <FileDropZone
              label={`${props.label} file`}
              accept=".csv,text/csv"
              hint={`A header row, then up to ${CSV_IMPORT_MAX_ROWS} rows.`}
              onFile={(chosen) => void choose(chosen)}
              onRefuse={setFailure}
            />
          }
        >
          {(chosen) => <ChosenFile file={chosen()} onRemove={clear} />}
        </Show>
        <Show when={failure()}>{(message) => <ActionFailure message={message()} />}</Show>
        <Show when={rows().length > 0}>
          <Table>
            <TableHeader>
              <TableRow>
                <For each={props.fields}>{(field) => <TableHead>{field.label}</TableHead>}</For>
              </TableRow>
            </TableHeader>
            <TableBody>
              <For each={rows().slice(0, PREVIEW_ROWS)}>
                {(row) => (
                  <TableRow>
                    <For each={props.fields}>
                      {(field) => <TableCell>{csvImportValueText(row[field.name])}</TableCell>}
                    </For>
                  </TableRow>
                )}
              </For>
            </TableBody>
          </Table>
          <p class="text-xs text-muted-foreground">
            The first {Math.min(rows().length, PREVIEW_ROWS)} of {rows().length} rows. At most{" "}
            {CSV_IMPORT_MAX_ROWS} rows per import.
          </p>
        </Show>
      </ConfirmDialog>
    </>
  );
};

export { CsvImportAction };
export type { CsvImportActionProps };
