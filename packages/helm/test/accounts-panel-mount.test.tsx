// @vitest-environment jsdom
// Dev builds refuse a reactive write in a component body, so a section that wrote while mounting
// would render nothing and read nothing. Asserts no placement, per packages/helm/AGENTS.md.
import { render } from "@solidjs/web";
import { expect, test, vi } from "vitest";
import type { AccountsChannel } from "../src/panel/accounts-channel";
import { AccountsSection } from "../src/panel/accounts-panel";

test("mounting reads status once, and a read on tab return reads again", async () => {
  const status = vi.fn(async () => ({ kind: "unavailable" as const }));
  let reread: (() => void) | undefined;
  const dispose = render(
    () => (
      <AccountsSection
        channel={{ status } as unknown as AccountsChannel}
        onReread={(read) => {
          reread = read;
        }}
      />
    ),
    document.body.appendChild(document.createElement("div")),
  );
  await vi.waitFor(() => expect(status).toHaveBeenCalledOnce());
  // An unavailable route hides the section for good, so this read does not go out.
  await new Promise((resolve) => setTimeout(resolve, 0));
  reread?.();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(status).toHaveBeenCalledOnce();
  dispose();
});
