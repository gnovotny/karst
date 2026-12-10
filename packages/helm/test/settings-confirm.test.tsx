// @vitest-environment jsdom
// Settings' confirmation dialog: which callback Escape answers, and that nothing answers while the
// action runs.
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { ConfirmDialog } from "../src/panel/settings-confirm";

afterEach(() => {
  document.body.replaceChildren();
});

function mount(options: { readonly dismiss: boolean; readonly loading: boolean }) {
  const onCancel = vi.fn();
  const onDismiss = vi.fn();
  const dispose = render(
    () => (
      <ConfirmDialog
        open
        title="Install new packages?"
        description="left-pad 1.3.0"
        action="Install"
        cancel="Decline"
        loading={options.loading}
        onConfirm={() => undefined}
        onCancel={onCancel}
        {...(options.dismiss ? { onDismiss } : {})}
      />
    ),
    document.body.appendChild(document.createElement("div")),
  );
  flush();
  return { onCancel, onDismiss, dispose };
}

const escape = async () => {
  const dialog = await vi.waitFor(() => {
    const found = document.querySelector("[data-settings-confirm]");
    if (found === null) throw new Error("the dialog is not open");
    return found;
  });
  dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flush();
};

test("Escape answers onDismiss, never onCancel, when onDismiss is given", async () => {
  const dialog = mount({ dismiss: true, loading: false });
  try {
    await escape();
    expect(dialog.onDismiss).toHaveBeenCalledTimes(1);
    expect(dialog.onCancel).not.toHaveBeenCalled();
  } finally {
    dialog.dispose();
  }
});

test("Escape answers onCancel without onDismiss, and nothing while the action runs", async () => {
  const plain = mount({ dismiss: false, loading: false });
  try {
    await escape();
    expect(plain.onCancel).toHaveBeenCalledTimes(1);
  } finally {
    plain.dispose();
  }
  document.body.replaceChildren();
  const running = mount({ dismiss: true, loading: true });
  try {
    await escape();
    expect(running.onDismiss).not.toHaveBeenCalled();
    expect(running.onCancel).not.toHaveBeenCalled();
  } finally {
    running.dispose();
  }
});
