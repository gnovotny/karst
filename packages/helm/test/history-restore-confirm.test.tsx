// @vitest-environment jsdom
// The one restore confirmation History and Undo/Redo share: its review step, an assessment's
// reasons and hold, and Cancel.

import type { BrowserRestoreConfirmationV1 } from "@karst/authoring-surface/project-history-browser";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";

import { RestoreConfirmDialog, type RestoreAssessment } from "../src/panel/history-restore-confirm";

const CONFIRMATION: BrowserRestoreConfirmationV1 = {
  assessmentId: "aa2_b3:x",
  reasons: ["Restoring removes the Notes table."],
};

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  flush();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flush();
};

function mount(assessment: RestoreAssessment | null) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const [open, setOpen] = createSignal(true);
  const host = document.body.appendChild(document.createElement("div"));
  dispose = render(
    () => (
      <RestoreConfirmDialog
        open={open()}
        title="Restore as latest"
        description="Revision 3."
        assessment={assessment}
        confirmLabel="Check and restore"
        holdLabel="Continue this restore"
        busy={false}
        loading={false}
        actionAttribute="data-history-action"
        confirmAction={assessment === null ? "confirm-restore" : "continue-restore"}
        cancelAction={assessment === null ? "cancel-restore" : "cancel-confirmation"}
        onConfirm={onConfirm}
        onCancel={() => {
          onCancel();
          setOpen(false);
        }}
      />
    ),
    host,
  );
  const action = (name: string) =>
    document.querySelector<HTMLButtonElement>(`[data-history-action="${name}"]`);
  return { onConfirm, onCancel, action };
}

test("the review names the restore and confirms with no answer", async () => {
  const { onConfirm, action } = mount(null);
  await settle();
  const dialog = document.querySelector('[data-history-restore-dialog="review"]');
  expect(dialog?.getAttribute("role")).toBe("alertdialog");
  expect(dialog?.textContent).toContain("Restore as latest");
  expect(dialog?.textContent).toContain("Revision 3.");
  // Focus on open is checked in a browser: jsdom never inserts the content the focus scope saw first.
  action("confirm-restore")!.click();
  expect(onConfirm).toHaveBeenCalledWith(null);
});

test("Cancel closes the review without confirming", async () => {
  const { onConfirm, onCancel, action } = mount(null);
  await settle();
  action("cancel-restore")!.click();
  await settle();
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onConfirm).not.toHaveBeenCalled();
});

test("an assessment lists its reasons, says a rejected answer no longer fits, and confirms through the hold", async () => {
  const { onConfirm, action } = mount({ confirmation: CONFIRMATION, rejected: true });
  await settle();
  const dialog = document.querySelector('[data-history-restore-dialog="confirm"]');
  expect(dialog?.textContent).toContain("Restoring removes the Notes table.");
  expect(dialog?.querySelector('[role="alert"]')?.textContent).toContain(
    "The data changed since the last check.",
  );
  // A press that is not a full hold asks again in place.
  action("continue-restore")!.click();
  await settle();
  action("continue-restore-confirm")!.click();
  expect(onConfirm).toHaveBeenCalledWith({
    assessmentId: CONFIRMATION.assessmentId,
    reasons: CONFIRMATION.reasons,
  });
});
