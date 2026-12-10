// @vitest-environment jsdom
//
// Host reactive scopes at the program mount: program source is authored
// code, so a program mounted inside host UI (Helm's workspace) stays in the authored
// reactive journal while the host UI around it is left out. The served library's journal
// installation (`installClientReactiveJournal`) supplies both the page-global host marker and the
// mount's authored mark. One document journal per file.
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  flush,
  getOwner,
  runWithOwner,
} from "solid-js";
import { identityOf } from "solid-js/instrument";
import { render } from "@solidjs/web";
import { describe, expect, test, vi } from "vitest";

import { Program } from "../../src/image/program";
import { installProgramHost } from "../../src/image/program-host";
import {
  HOST_REACTIVE_SCOPE,
  installClientReactiveJournal,
} from "../../src/image/reactive-journal";

type JournalModule = typeof import("../../../solid-kernel/types/signals/src/wiring/journal.js");
const kernelJournal = await vi.importActual<JournalModule>(
  "../../../solid-kernel/signals/src/wiring/journal.js",
);

describe("a program mounted inside a host scope", () => {
  test("is journaled; the host UI around it is not", () => {
    const diagnostics: unknown[] = [];
    installClientReactiveJournal<typeof kernelJournal.CANONICAL_BUDGET_EXCEEDED>(
      (config) =>
        Object.assign(kernelJournal.installJournal(config), {
          markScope: kernelJournal.markReactiveScope,
        }),
      () => {},
      flush,
      {
        limits: {
          closedTransactions: 10_000,
          retainedBytes: 8 * 1024 * 1024,
          activeTransactionBytes: 4 * 1024 * 1024,
        },
        canonicalInspection: {
          ownKeys: (value, maximumKeys) => {
            const keys = Reflect.ownKeys(value);
            return keys.length <= maximumKeys ? keys : kernelJournal.CANONICAL_BUDGET_EXCEEDED;
          },
          bigintToString: (value, maximumCodeUnits) => {
            const spelling = String(value);
            return spelling.length <= maximumCodeUnits
              ? spelling
              : kernelJournal.CANONICAL_BUDGET_EXCEEDED;
          },
        },
        emit: (diagnostic) => {
          diagnostics.push(diagnostic);
        },
      },
    );
    let setProgram!: (value: number) => number;
    let programMemo!: () => number;
    installProgramHost({
      mount(request) {
        let dispose!: () => void;
        runWithOwner(request.owner as never, () =>
          createRoot((done) => {
            dispose = done;
            const [value, set] = createSignal(0);
            setProgram = set;
            programMemo = createMemo(() => value() + 1);
            createEffect(
              () => programMemo(),
              () => {},
            );
          }),
        );
        return {
          status: () => ({
            phase: "running",
            settledHead: "p@1",
            compatibility: "eligible",
            runningRevision: "p@1",
            streaming: false,
            error: null,
            resetSignals: [],
          }),
          subscribe: () => () => {},
          dispose: () => dispose(),
        };
      },
    });

    const markHost = (globalThis as { [HOST_REACTIVE_SCOPE]?: (owner: object) => void })[
      HOST_REACTIVE_SCOPE
    ]!;
    let setPanel!: (value: number) => number;
    let panelMemo!: () => number;
    const element = document.body.appendChild(document.createElement("div"));
    const dispose = render(
      () =>
        createRoot(() => {
          markHost(getOwner()!);
          const [panel, set] = createSignal(0);
          setPanel = set;
          panelMemo = createMemo(() => panel() + 1);
          createEffect(
            () => panelMemo(),
            () => {},
          );
          return (
            <section>
              <Program id="p" />
            </section>
          );
        }),
      element,
    );
    flush();
    expect(element.querySelector("[data-program-mount]")).not.toBeNull();

    kernelJournal.resetJournal();
    setPanel(1);
    flush();
    expect(kernelJournal.readJournal()).toEqual([]);
    setProgram(1);
    flush();
    const records = kernelJournal.readJournal();
    expect(records).toHaveLength(1);
    const cells = records[0]!.commits.map((commit) => commit.cell);
    expect(cells).toContain(identityOf(programMemo));
    expect(cells).not.toContain(identityOf(panelMemo));
    expect(diagnostics).toEqual([]);
    dispose();
  });
});
