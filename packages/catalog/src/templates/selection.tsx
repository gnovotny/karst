import type { JSX } from "@solidjs/web";
import { children, createSignal, Show } from "solid-js";
import { Dialog, DialogContent, DialogTitle, Sheet, SheetContent, SheetTitle } from "karst/catalog";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/**
 * Shares the selected record between a list and its detail, beside the list or in a sheet or dialog.
 * Both children use this collection; row actions bind select and rowId, and the detail binds id to
 * selectedId. Closing an overlay clears the selection.
 */
export function Selection() {
  const collection = hole<CollectionName>("collection", {
    doc: "The collection shared by the list and detail.",
  });
  const [selected, setSelected] = createSignal<string | undefined>(undefined);
  const selectedId: () => string | undefined = selected;
  const select: (id: string) => void = (id) => setSelected(id);
  const list = (): JSX.Element => (
    <>
      {hole<JSX.Element>("list", {
        provides: "collection",
        doc: "The record list. An OpenRecordAction row action binds select and rowId.",
      })}
    </>
  );
  const detail = children(() => (
    <>
      {hole<JSX.Element>("detail", {
        provides: "collection",
        doc: "The record detail. Bind its id slot to selectedId.",
      })}
    </>
  ));
  const title =
    hole<string>("title", {
      required: false,
      doc: "Accessible overlay title. Defaults to the collection label.",
    }) ?? collection;
  const onOpenChange = (open: boolean): void => {
    if (!open) setSelected(undefined);
  };
  // Beside: once a record is picked, the detail in a bordered panel that enters over 240 ms on
  // each pick.
  const beside = (): JSX.Element => (
    <div class="grid gap-4 md:grid-cols-2 md:items-start">
      {list()}
      <Show when={selectedId()} keyed>
        <div class="grid min-w-0 gap-4 rounded-xl border bg-card p-4 animate-in fade-in-0 slide-in-from-right-2 duration-240 ease-out">
          {detail()}
        </div>
      </Show>
    </div>
  );
  const sheet = (): JSX.Element => (
    <>
      {list()}
      <Sheet open={selectedId() !== undefined} onOpenChange={onOpenChange}>
        <SheetContent position="right">
          <SheetTitle class="sr-only">{title}</SheetTitle>
          {detail()}
        </SheetContent>
      </Sheet>
    </>
  );
  const dialog = (): JSX.Element => (
    <>
      {list()}
      <Dialog open={selectedId() !== undefined} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle class="sr-only">{title}</DialogTitle>
          {detail()}
        </DialogContent>
      </Dialog>
    </>
  );
  const views = { beside, sheet, dialog };
  return views[
    hole<"beside" | "sheet" | "dialog">("open", {
      required: false,
      doc: "Open the selected detail beside the list, in a sheet on the right, or in a dialog. Defaults to beside.",
    }) ?? "beside"
  ]();
}
