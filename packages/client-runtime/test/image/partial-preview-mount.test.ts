// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import { enablePartialPreviewFenceV1 } from "@karst/client-runtime/partial-preview-interaction";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import type { ProgramClientImagePort } from "@karst/client-runtime/program-client-binding";
import { asReleaseImageId } from "@karst/atlas";
import {
  PROGRAM_CLIENT_LIBRARY_ID,
  programClientSuccessorFor,
} from "./fixtures/program-client-successor";

const IMAGE = asReleaseImageId(`b3:${"5".repeat(32)}`);
const MAIN = "karst-programs/partial/Main.tsx";
const SAVED = `mpr1_b3:${"c".repeat(32)}`;
const PREVIEW = `mpr1_b3:${"d".repeat(32)}`;
const PROJECTION = `pcp1_b3:${"a".repeat(32)}`;
const native = Object.freeze({ ...web, ...solid });
const image: ProgramClientImagePort = {
  current: () => ({
    releaseImageId: IMAGE,
    installation: image,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: native,
  }),
  resolveExport: () => ({ status: "module-missing" }),
  onSuperseded: () => () => undefined,
  hostDiagnostic: () => undefined,
};
const saved =
  'import { createSignal } from "solid-js"; export default function Main() { const [count, setCount] = createSignal(0); return <button onClick={() => setCount(count() + 1)}>Saved {count()}</button>; }';
const candidate = `import { createSignal, createMemo } from "solid-js"; import { Portal } from "@solidjs/web";
function Child(props: { value: number }) { return <span>Child {props.value}</span>; }
export default function Main() { const [count, setCount] = createSignal(0); const doubled = createMemo(() => count() * 2);
return <div><button onClick={() => setCount(count() + 1)}>Preview {count()}</button><Child value={doubled()}/><Portal><button id="portal">Portaled</button></Portal><Portal mount={document.querySelector('[data-helm-shell]')!}><button id="controls-portal">Controls portal</button></Portal></div>; }`;
const issue = (source: string, revision: string, partial: boolean) =>
  programClientSuccessorFor({
    app: {},
    programPath: MAIN,
    program: source,
    image: IMAGE,
    programRevisionId: revision,
    ...(partial
      ? {
          stream: { streamId: "call", seq: 1 },
          binding: (binding) => ({
            ...binding,
            stream: { streamId: "call", seq: 1, partialProjectionId: PROJECTION },
          }),
        }
      : {}),
  });

describe("partial preview mount", () => {
  beforeAll(() => enablePartialPreviewFenceV1(document));
  it("adds qualified imports and a child, fences its portal, retains settled state and releases on cancel/final update", async () => {
    const host = document.createElement("section");
    document.body.append(host);
    const helmShell = document.createElement("aside");
    helmShell.setAttribute("data-helm-shell", "");
    helmShell.innerHTML = "<button>Cancel</button>";
    document.body.append(helmShell);
    const failures: unknown[] = [];
    const initial = await issue(saved, SAVED, false);
    const next = await issue(candidate, PREVIEW, true);
    const result = await mountProgramClient(initial.bytes, {
      image,
      container: host,
      onFailure: (failure) => failures.push(failure),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    try {
      host.querySelector("button")!.click();
      solid.flush();
      expect(host.textContent).toBe("Saved 1");
      expect(await result.mount.preview(next.bytes)).toMatchObject({ ok: true });
      solid.flush();
      await Promise.resolve();
      expect(host.textContent).toContain("Preview 1Child 2");
      expect(host.hasAttribute("inert")).toBe(true);
      expect(document.querySelector("#portal")!.closest("[inert]")).not.toBeNull();
      expect(document.querySelector("#controls-portal")!.closest("[inert]")).not.toBeNull();
      expect(helmShell.querySelector("button")!.closest("[inert]")).toBeNull();
      expect(await result.mount.revertPreview()).toMatchObject({ ok: true });
      expect(host.textContent).toBe("Saved 1");
      expect(host.hasAttribute("inert")).toBe(false);
      expect(document.querySelector("#portal")).toBeNull();
      expect(await result.mount.preview(next.bytes)).toMatchObject({ ok: true });
      const final = await issue(candidate, `mpr1_b3:${"e".repeat(32)}`, false);
      expect(await result.mount.update(final.bytes)).toMatchObject({ ok: true });
      expect(host.hasAttribute("inert")).toBe(false);
      expect(document.querySelector("#portal")!.closest("[inert]")).toBeNull();
      expect(failures).toEqual([]);
    } finally {
      result.mount.dispose();
      host.remove();
      helmShell.remove();
    }
  });
});
