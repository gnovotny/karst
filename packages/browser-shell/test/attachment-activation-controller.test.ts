// The page's attached-program activation follows the
// installed selection as all-or-nothing successions and joins native reveals. The runtime module
// and gateway are fakes; `attachment-activation.test.tsx` (client-compiler) proves the runtime's
// placement, settlement and in-place updates against production compile output and the real
// patch loader.
import { describe, expect, it } from "vitest";
import { encodeOperationResult, encodeTransportTuple } from "@karst/server-operation";
import type { AttachmentEntryV1 } from "@karst/atlas";
import type {
  AttachmentContinuityCauseV1,
  AttachmentPageDiagnosticV1,
  ProgramAttachmentEventV1,
  ProgramAttachmentInputV1,
  ProgramAttachmentUpdateBeginV1,
} from "@karst/client-runtime/program-attachment-activation";

import { createAttachmentActivationController } from "../src/attachment-activation-controller";
import { createAttachmentSelectionHolderV1 } from "../src/attachment-selection-holder";
import { projectBrowserAttachmentStatusV1 } from "../src/attachment-status-report";
import { ownProjectBrowserAttachmentStatusV1 } from "../src/project-browser-protocol";
import { ownAttachmentSupportV1 } from "../src/attachment-support";
import type { ProgramOpenResponseV1 } from "../src/program-protocol";

/** The fake owner's successor message; the fake runtime only checks it arrived as issued. */
const messageOf = (revisionId: string) => ({
  abi: "nf-successor/6",
  projection: "client",
  binding: { kind: "program-client", programRevisionId: revisionId },
});
import {
  BASE,
  composition,
  deleteButton,
  rowBadge,
  selectionAt,
  successorOf,
} from "../../atlas/test/attachment-selection-fixtures";
import {
  createProgramStyleRegistry,
  ProgramStyleRefusal,
  type ProgramStylesV1,
  type ProgramStyleRegistry,
} from "../src/program-style-registry";
import { entry, index, payload, Sheet } from "./program-style-fixtures";

const OTHER_REVISION = `mpr1_b3:${"d".repeat(32)}` as const;
const TABLES = new Map();

const refused = (code: string) => ({
  revision: 1 as const,
  kind: "refused" as const,
  diagnostics: [
    {
      code,
      fault: "system" as const,
      message: code,
      repair: { id: "refetch-attachment-selection" },
    },
  ],
});
const updateRefused = (entry: AttachmentEntryV1): AttachmentPageDiagnosticV1 => ({
  code: "KST_ATTACHED_PROGRAM_UPDATE_REFUSED",
  fault: "user",
  message: "update",
  repairId: "repair-attached-program",
  params: {
    programId: entry.programId,
    revisionId: entry.revisionId,
    runningRevisionId: "r",
    reason: "update-failed",
    causes: ["KST_INTERPRETED_FORM_UNSUPPORTED"],
  },
});

function harness(
  options: {
    refuse?: (programId: string, revisionId: string) => ProgramOpenResponseV1 | undefined;
    /** Holds each open until it resolves. */
    gate?: () => Promise<void>;
    /** An in-place update's `begin` answer for the target entry; default ok. */
    begin?: (entry: AttachmentEntryV1) => AttachmentPageDiagnosticV1 | undefined;
    /** A fresh open's preparation refusal; default none. */
    refusePrepare?: (entry: AttachmentEntryV1) => AttachmentPageDiagnosticV1 | undefined;
    /** An in-place update's preparation refusal; default none. */
    refuseUpdate?: (entry: AttachmentEntryV1) => AttachmentPageDiagnosticV1 | undefined;
    /** A fresh open's preparation throws; default no. */
    throwPrepare?: (entry: AttachmentEntryV1) => boolean;
    /** Committing a fresh open or an in-place update throws; default no. */
    throwCommit?: (entry: AttachmentEntryV1) => boolean;
    /** Loading the program runtime module fails; default no. */
    failLoad?: () => boolean;
    /** The page's program style registry; each open then carries `stylesFor` its revision. */
    styles?: ProgramStyleRegistry;
    stylesFor?: (programId: string, revisionId: string) => ProgramStylesV1;
  } = {},
) {
  const log: string[] = [];
  const queue: Array<() => void> = [];
  type Row = {
    input: ProgramAttachmentInputV1;
    revisionId: string;
    detached: boolean;
    environments: number;
    settled: string[];
  };
  const attached: Row[] = [];
  const reported: string[] = [];
  /** The record each open named as the one the page runs (undefined: none). */
  const haves: Array<string | undefined> = [];
  const held: Array<{ activationId: string; resolve: () => void }> = [];
  let loads = 0;
  let activation = 0;
  let imageId = "b3:image-1";
  const holder = createAttachmentSelectionHolderV1();
  const controller = createAttachmentActivationController({
    gateway: {
      async openRevision(programId, revisionId, have) {
        log.push(`open ${programId} ${revisionId.slice(-1)}`);
        haves.push(have);
        await options.gate?.();
        return (
          options.refuse?.(programId, revisionId) ?? {
            revision: 1,
            kind: "opened",
            activationId: `mca1_${(activation += 1)}`,
            revisionId,
            successor: messageOf(revisionId),
            ...(options.stylesFor === undefined
              ? {}
              : { styles: options.stylesFor(programId, revisionId) }),
          }
        );
      },
      async release(ids, keepalive) {
        log.push(`release ${ids.join(",")}${keepalive === true ? " keepalive" : ""}`);
      },
      async call(call) {
        log.push(`call ${call.activationId}`);
        await new Promise<void>((resolve) =>
          held.push({ activationId: call.activationId, resolve }),
        );
        return {
          revision: 1,
          kind: "returned",
          encodedResult: (encodeOperationResult(`done ${call.activationId}`) as { encoded: string })
            .encoded,
        };
      },
    },
    loadRuntime: async () => {
      loads += 1;
      if (options.failLoad?.() === true) throw new TypeError("runtime did not load");
      return {
        async prepareProgramAttachment(message: unknown, input: ProgramAttachmentInputV1) {
          expect(message).toEqual(messageOf(input.entry.revisionId));
          log.push(
            `prepare ${input.entry.programId} ${input.supportTables(imageId) === TABLES ? "tables" : "no-tables"}`,
          );
          if (options.throwPrepare?.(input.entry) === true) throw new TypeError("prepare threw");
          const refusal = options.refusePrepare?.(input.entry);
          if (refusal !== undefined) return { ok: false as const, diagnostics: [refusal] };
          let open = true;
          return {
            ok: true as const,
            prepared: {
              activationId: "unused",
              programRevisionId: input.entry.revisionId,
              valid: () => open,
              abort() {
                if (open) log.push(`abort ${input.entry.programId}`);
                open = false;
              },
              commit() {
                open = false;
                if (options.throwCommit?.(input.entry) === true)
                  throw new TypeError("commit threw");
                const row: Row = {
                  input,
                  revisionId: input.entry.revisionId,
                  detached: false,
                  environments: 2,
                  settled: [],
                };
                attached.push(row);
                log.push(`attach ${input.entry.programId}`);
                return {
                  get activationId() {
                    return "unused";
                  },
                  get programRevisionId() {
                    return row.revisionId;
                  },
                  get recordId() {
                    return `record:${row.revisionId}`;
                  },
                  units: new Map(),
                  environments: () => (row.detached ? 0 : row.environments),
                  detach() {
                    if (!row.detached) log.push(`detach ${input.entry.programId}`);
                    row.detached = true;
                  },
                  settle(entry: AttachmentEntryV1) {
                    row.settled.push(entry.revisionId);
                    log.push(`settle ${entry.programId} ${entry.revisionId.slice(-1)}`);
                  },
                  hold() {
                    log.push(`hold ${input.entry.programId}`);
                    return () => log.push(`unhold ${input.entry.programId}`);
                  },
                  async prepareRevision(message: unknown, entry: AttachmentEntryV1) {
                    expect(message).toEqual(messageOf(entry.revisionId));
                    log.push(`prepare-update ${entry.programId} ${entry.revisionId.slice(-1)}`);
                    const refusal = options.refuseUpdate?.(entry);
                    if (refusal !== undefined)
                      return { ok: false as const, diagnostics: [refusal] };
                    return {
                      ok: true as const,
                      revision: {
                        activationId: "unused",
                        programRevisionId: entry.revisionId,
                        valid: () => !row.detached,
                        begin(): ProgramAttachmentUpdateBeginV1 {
                          const refusal = options.begin?.(entry);
                          if (refusal !== undefined) {
                            log.push(`begin-refused ${entry.programId}`);
                            return { ok: false, diagnostics: [refusal] };
                          }
                          log.push(`begin ${entry.programId}`);
                          return {
                            ok: true,
                            commit() {
                              if (options.throwCommit?.(entry) === true)
                                throw new TypeError("commit threw");
                              row.revisionId = entry.revisionId;
                              log.push(`update ${entry.programId} ${entry.revisionId.slice(-1)}`);
                            },
                            abort() {
                              log.push(`revert ${entry.programId}`);
                            },
                          };
                        },
                      },
                    };
                  },
                };
              },
            },
          };
        },
      };
    },
    report: (diagnostic) => reported.push(diagnostic.code),
    defer: (run) => queue.push(run),
    ...(options.styles === undefined ? {} : { styles: options.styles }),
  });
  controller.bindLibrary({
    installedClientImagePort: { current: () => ({ releaseImageId: imageId }) },
  });
  controller.noteSupport("b3:image-1", TABLES);
  controller.noteSupport("b3:image-2", TABLES);
  controller.follow(holder);
  let current: ReturnType<typeof selectionAt> | undefined;
  const next = (entries: Parameters<typeof composition>[0]) => {
    const witness = composition(entries, true, BASE);
    current = current === undefined ? selectionAt(witness) : successorOf(current, witness);
    return current;
  };
  /** The host's next selection epoch for the running base. */
  const install = (entries: Parameters<typeof composition>[0]) => {
    const selection = next(entries);
    return selection.scope.epoch === 0
      ? holder.adoptRelease({ hostIncarnation: "host-1", selection })
      : holder.offer({ hostIncarnation: "host-1", selection });
  };
  /** Run deferred reconciliations and settle opens until nothing more is scheduled. */
  const drain = async () => {
    do {
      while (queue.length > 0) queue.shift()!();
      for (let index = 0; index < 40; index += 1) await Promise.resolve();
    } while (queue.length > 0);
  };
  /**
   * An in-place reveal to `nextImage` carrying the release's selection `entries`, as the shell
   * composes it: the activation commits, the holder adopts, then the reveal settles (or the holder
   * restores and the activation aborts).
   */
  const reveal = (
    nextImage: string,
    entries: Parameters<typeof composition>[0] | undefined,
    fails = false,
  ) => {
    const participant = controller.revealParticipant();
    participant.commit();
    const undo =
      entries === undefined
        ? () => undefined
        : holder.adoptRelease({ hostIncarnation: "host-1", selection: next(entries) });
    if (fails) {
      undo();
      participant.abort();
      return;
    }
    imageId = nextImage;
    participant.settle!();
    controller.releaseInstalled();
  };
  /**
   * An in-place reveal of a release that went out without its selection, as the shell composes
   * it: the holder keeps its selection, requalifying, until the read for the release answers.
   */
  const bareReveal = (nextImage: string) => {
    const participant = controller.revealParticipant();
    participant.commit();
    holder.requalify();
    imageId = nextImage;
    participant.settle!();
    controller.releaseInstalled();
  };
  /** The settled read for the running release answers with `entries` (undefined: none). */
  const answer = (entries: Parameters<typeof composition>[0] | undefined) =>
    entries === undefined
      ? holder.adoptRelease(undefined, true)
      : holder.adoptRelease({ hostIncarnation: "host-1", selection: next(entries) });
  const dispatch = (row: Row, entryId = "server:entry") =>
    row.input.dispatch!.dispatch({
      activationId: "ignored",
      entryId,
      args: [],
      encodedArgs: (encodeTransportTuple([]) as { encoded: string }).encoded,
    } as never);
  return {
    controller,
    holder,
    log,
    attached,
    reported,
    held,
    haves,
    install,
    drain,
    reveal,
    bareReveal,
    answer,
    dispatch,
    loads: () => loads,
    setImage(nextImage: string) {
      imageId = nextImage;
    },
  };
}

const failure = (cause: string): AttachmentPageDiagnosticV1 => ({
  code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
  fault: "user",
  message: "failed",
  repairId: "repair-attached-program",
  params: {
    programId: "row-delete",
    revisionId: deleteButton().revisionId,
    phase: "render",
    stopCode: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
    cause,
  },
});
const phases = (page: ReturnType<typeof harness>) =>
  page.controller.status().programs.map((row) => [row.programId, row.phase]);
const opens = (page: ReturnType<typeof harness>) =>
  page.log.filter((line) => line.startsWith("open"));

describe("attached-program successions on the page", () => {
  it("loads nothing and opens nothing while the page holds no selection or an empty one", async () => {
    const page = harness();
    await page.drain();
    page.install([]);
    page.controller.releaseInstalled();
    await page.drain();
    expect(page.loads()).toBe(0);
    expect(page.log).toEqual([]);
    expect(page.controller.status()).toMatchObject({ programs: [], diagnostics: [] });
    expect(page.controller.status().runningSelectionId).toBe(
      page.holder.installed!.selection.selectionId,
    );
  });

  it("prepares every program before any commits, then removes, updates in place and opens together", async () => {
    const page = harness();
    page.install([deleteButton(), rowBadge()]);
    await page.drain();
    expect(page.loads()).toBe(1);
    expect(page.log).toEqual([
      "open audit-badge c",
      "open row-delete a",
      "prepare audit-badge tables",
      "prepare row-delete tables",
      "attach audit-badge",
      "attach row-delete",
    ]);
    const first = page.holder.installed!.selection.selectionId;
    expect(page.controller.status()).toMatchObject({
      runningSelectionId: first,
      installedSelectionId: first,
    });
    expect(phases(page)).toEqual([
      ["audit-badge", "running"],
      ["row-delete", "running"],
    ]);

    // The badge goes and the delete revision changes: nothing changes until both are ready, then
    // the removal, the in-place update and the release of the replaced activation land together.
    page.log.length = 0;
    page.haves.length = 0;
    page.install([deleteButton({ revisionId: OTHER_REVISION })]);
    expect(page.log).toEqual([]);
    const second = page.holder.installed!.selection.selectionId;
    expect(page.controller.status()).toMatchObject({
      runningSelectionId: first,
      installedSelectionId: second,
    });
    await page.drain();
    // The in-place open names the record the running attachment committed, so state can carry.
    expect(page.haves).toEqual([`record:${page.attached[1]!.input.entry.revisionId}`]);
    expect(page.log).toEqual([
      "open row-delete d",
      "prepare-update row-delete d",
      "begin row-delete",
      "detach audit-badge",
      "release mca1_1",
      "update row-delete d",
      "release mca1_2",
    ]);
    expect(
      page.attached.map((row) => [
        row.input.entry.programId,
        row.detached,
        row.revisionId.slice(-1),
      ]),
    ).toEqual([
      ["audit-badge", true, "c"],
      ["row-delete", false, "d"],
    ]);
    expect(page.controller.status()).toMatchObject({
      runningSelectionId: second,
      installedSelectionId: second,
    });
    expect(
      page.controller
        .status()
        .programs.map((row) => [row.programId, row.revisionId.slice(-1), row.phase]),
    ).toEqual([["row-delete", "d", "running"]]);
  });

  it("aborts the whole succession on a transient refusal, keeps the running selection, and retries when something moves", async () => {
    let refuseBadge = true;
    const page = harness({
      refuse: (programId) =>
        programId === "audit-badge" && refuseBadge
          ? refused("KST_ATTACHED_REVISION_NOT_EXECUTING")
          : undefined,
    });
    page.install([deleteButton()]);
    await page.drain();
    const running = page.holder.installed!.selection.selectionId;
    page.log.length = 0;

    page.install([deleteButton({ revisionId: OTHER_REVISION }), rowBadge()]);
    await page.drain();
    // The update was prepared but never began; nothing attached; the opened activation is released.
    expect(page.log).toEqual([
      "open audit-badge c",
      "open row-delete d",
      "prepare-update row-delete d",
      "release mca1_2",
    ]);
    expect(
      page.attached.map((row) => [
        row.input.entry.programId,
        row.detached,
        row.revisionId.slice(-1),
      ]),
    ).toEqual([["row-delete", false, "a"]]);
    const status = page.controller.status();
    expect(status.runningSelectionId).toBe(running);
    expect(
      status.diagnostics.map((row) => [
        row.code,
        row.params.programIds,
        row.params.causes,
        row.params.runningSelectionId,
      ]),
    ).toEqual([
      [
        "KST_ATTACHMENT_SUCCESSION_ABORTED",
        ["audit-badge"],
        ["KST_ATTACHED_REVISION_NOT_EXECUTING"],
        running,
      ],
    ]);
    // A selection race is transient: the program waits for the next event.
    expect(phases(page)).toEqual([
      ["row-delete", "running"],
      ["audit-badge", "waiting"],
    ]);
    expect(page.reported).toEqual([
      "KST_ATTACHED_REVISION_NOT_EXECUTING",
      "KST_ATTACHMENT_SUCCESSION_ABORTED",
    ]);
    // Nothing moved: no new attempt, however often the page reconciles.
    page.controller.status();
    await page.drain();
    expect(opens(page)).toHaveLength(2);

    // The next installed release: the succession is attempted again and commits.
    refuseBadge = false;
    page.controller.releaseInstalled();
    await page.drain();
    expect(page.controller.status()).toMatchObject({
      runningSelectionId: page.holder.installed!.selection.selectionId,
      diagnostics: [],
    });
    expect(phases(page)).toEqual([
      ["row-delete", "running"],
      ["audit-badge", "running"],
    ]);
    expect(
      page.attached.map((row) => [row.input.entry.programId, row.revisionId.slice(-1)]),
    ).toEqual([
      ["row-delete", "d"],
      ["audit-badge", "c"],
    ]);
  });

  it("replaces a program whose in-place update cannot begin, and commits it with the rest (coded reset)", async () => {
    const page = harness({
      begin: (entry) => (entry.revisionId === OTHER_REVISION ? updateRefused(entry) : undefined),
    });
    page.install([deleteButton()]);
    await page.drain();
    page.log.length = 0;
    page.install([deleteButton({ revisionId: OTHER_REVISION }), rowBadge()]);
    await page.drain();
    // The refused update's activation is reused by a fresh open of the new revision, which
    // replaces the running attachment in the same commit as the badge's open.
    expect(page.log).toEqual([
      "open audit-badge c",
      "open row-delete d",
      "prepare audit-badge tables",
      "prepare-update row-delete d",
      "begin-refused row-delete",
      "prepare row-delete tables",
      "attach audit-badge",
      "detach row-delete",
      "release mca1_1",
      "attach row-delete",
    ]);
    expect(
      page.attached.map((row) => [
        row.input.entry.programId,
        row.detached,
        row.revisionId.slice(-1),
      ]),
    ).toEqual([
      ["row-delete", true, "a"],
      ["audit-badge", false, "c"],
      ["row-delete", false, "d"],
    ]);
    expect(page.controller.status()).toMatchObject({
      runningSelectionId: page.holder.installed!.selection.selectionId,
      diagnostics: [],
    });
    expect(
      page.controller
        .status()
        .programs.map((row) => [
          row.programId,
          row.revisionId.slice(-1),
          row.phase,
          row.diagnostics.map((d) => d.code),
        ]),
    ).toEqual([
      ["row-delete", "d", "running", ["KST_ATTACHED_PROGRAM_UPDATE_REFUSED"]],
      ["audit-badge", "c", "running", []],
    ]);
    expect(page.reported).toEqual(["KST_ATTACHED_PROGRAM_UPDATE_REFUSED"]);
  });

  it("replaces a program whose update preparation is refused deterministically", async () => {
    const page = harness({ refuseUpdate: (entry) => updateRefused(entry) });
    page.install([deleteButton()]);
    await page.drain();
    page.log.length = 0;
    page.install([deleteButton({ revisionId: OTHER_REVISION })]);
    await page.drain();
    expect(page.log).toEqual([
      "open row-delete d",
      "prepare-update row-delete d",
      "prepare row-delete tables",
      "detach row-delete",
      "release mca1_1",
      "attach row-delete",
    ]);
    expect(phases(page)).toEqual([["row-delete", "running"]]);
  });

  it("commits the rest when one program is refused deterministically, applies removals, and leaves that one not executing", async () => {
    let refuseBadge = true;
    const operationRefused = (entry: AttachmentEntryV1): AttachmentPageDiagnosticV1 => ({
      code: "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
      fault: "user",
      message: "refused",
      repairId: "repair-attached-program",
      params: {
        programId: entry.programId,
        revisionId: entry.revisionId,
        operationId: "badge",
        reason: "unknown-anchor",
      },
    });
    const page = harness({
      refusePrepare: (entry) =>
        entry.programId === "audit-badge" && refuseBadge ? operationRefused(entry) : undefined,
    });
    page.install([deleteButton()]);
    await page.drain();
    page.log.length = 0;
    // The delete program is removed and the badge is added, but the badge's operations do not resolve.
    page.install([rowBadge()]);
    await page.drain();
    expect(page.log).toEqual([
      "open audit-badge c",
      "prepare audit-badge tables",
      "release mca1_2",
      "detach row-delete",
      "release mca1_1",
    ]);
    expect(page.controller.status()).toMatchObject({
      runningSelectionId: page.holder.installed!.selection.selectionId,
      diagnostics: [],
    });
    expect(
      page.controller
        .status()
        .programs.map((row) => [row.programId, row.phase, row.diagnostics.map((d) => d.code)]),
    ).toEqual([["audit-badge", "refused", ["KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE"]]]);
    expect(page.reported).toEqual(["KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE"]);
    // Not retried until something moves; then it opens.
    await page.drain();
    expect(opens(page)).toHaveLength(1);
    refuseBadge = false;
    page.controller.releaseInstalled();
    await page.drain();
    expect(phases(page)).toEqual([["audit-badge", "running"]]);
  });

  it("treats an unreachable or misanswering host as transient: the running revision keeps running (review)", async () => {
    for (const [code, reason, repairId] of [
      ["KST_PROGRAM_SERVER_HOST_UNREACHABLE", "host-unreachable", "retry-after"],
      [
        "KST_PROGRAM_SERVER_ACTIVATION_NOT_ESTABLISHED",
        "host-answer-invalid",
        "report-system-fault",
      ],
    ] as const) {
      let refuse = true;
      const page = harness({
        refuse: (_programId, revisionId) =>
          refuse && revisionId === OTHER_REVISION
            ? {
                revision: 1 as const,
                kind: "refused" as const,
                diagnostics: [
                  {
                    code,
                    fault: "system" as const,
                    message: reason,
                    repair: {
                      id: repairId,
                      params: { reason, activationId: null, entryId: null },
                    },
                  },
                ],
              }
            : undefined,
      });
      page.install([deleteButton()]);
      await page.drain();
      const running = page.holder.installed!.selection.selectionId;
      page.install([deleteButton({ revisionId: OTHER_REVISION })]);
      await page.drain();
      expect(page.attached.map((row) => [row.detached, row.revisionId.slice(-1)])).toEqual([
        [false, "a"],
      ]);
      expect(page.controller.status().runningSelectionId).toBe(running);
      expect(
        page.controller.status().diagnostics.map((row) => [row.code, row.params.causes]),
      ).toEqual([["KST_ATTACHMENT_SUCCESSION_ABORTED", [code]]]);
      expect(phases(page)).toEqual([["row-delete", "running"]]);
      refuse = false;
      page.controller.releaseInstalled();
      await page.drain();
      expect(page.attached.map((row) => [row.detached, row.revisionId.slice(-1)])).toEqual([
        [false, "d"],
      ]);
    }
  });

  it("holds a succession for a runtime that did not load, but not for an envelope whose preparation throws (review)", async () => {
    let failLoad = true;
    const page = harness({
      failLoad: () => failLoad,
      throwPrepare: (entry) => entry.programId === "audit-badge",
    });
    page.install([deleteButton(), rowBadge()]);
    await page.drain();
    expect(page.attached).toEqual([]);
    expect(
      page.controller.status().diagnostics.map((row) => [row.code, row.params.causes]),
    ).toEqual([
      [
        "KST_ATTACHMENT_SUCCESSION_ABORTED",
        ["KST_ATTACHED_PROGRAM_START_FAILED", "KST_ATTACHED_PROGRAM_START_FAILED"],
      ],
    ]);
    failLoad = false;
    page.controller.releaseInstalled();
    await page.drain();
    // The badge's preparation threw: it does not execute (coded `prepare`); the delete program runs.
    expect(page.attached.map((row) => row.input.entry.programId)).toEqual(["row-delete"]);
    expect(page.controller.status()).toMatchObject({
      runningSelectionId: page.holder.installed!.selection.selectionId,
      diagnostics: [],
    });
    expect(
      page.controller
        .status()
        .programs.map((row) => [
          row.programId,
          row.phase,
          row.diagnostics.map(
            (d) =>
              (d as AttachmentPageDiagnosticV1 & { params: { reason?: string } }).params.reason,
          ),
        ]),
    ).toEqual([
      ["audit-badge", "refused", ["prepare"]],
      ["row-delete", "running", []],
    ]);
  });

  it("contains a commit that throws to its program: the others still commit (review)", async () => {
    let throwing = false;
    const page = harness({ throwCommit: (entry) => throwing && entry.programId === "row-delete" });
    page.install([deleteButton()]);
    await page.drain();
    throwing = true;
    page.log.length = 0;
    page.install([deleteButton({ revisionId: OTHER_REVISION }), rowBadge()]);
    await page.drain();
    expect(page.log).toEqual([
      "open audit-badge c",
      "open row-delete d",
      "prepare audit-badge tables",
      "prepare-update row-delete d",
      "begin row-delete",
      "detach row-delete",
      "release mca1_1",
      "release mca1_3",
      "attach audit-badge",
    ]);
    expect(page.controller.status()).toMatchObject({
      runningSelectionId: page.holder.installed!.selection.selectionId,
      diagnostics: [],
    });
    expect(
      page.controller
        .status()
        .programs.map((row) => [
          row.programId,
          row.phase,
          row.diagnostics.map(
            (d) =>
              (d as AttachmentPageDiagnosticV1 & { params: { reason?: string } }).params.reason,
          ),
        ]),
    ).toEqual([
      ["row-delete", "refused", ["commit"]],
      ["audit-badge", "running", []],
    ]);
  });

  it("aborts a succession a newer selection overtook while it prepared, and moves to the newer one", async () => {
    const holds: Array<() => void> = [];
    const page = harness({
      gate: () =>
        new Promise<void>((resolve) => {
          holds.push(resolve);
        }),
    });
    const release = () => {
      for (const hold of holds.splice(0)) hold();
    };
    page.install([deleteButton()]);
    await page.drain();
    page.install([deleteButton(), rowBadge()]);
    await page.drain();
    release();
    await page.drain();
    // The first succession prepared, saw it was overtaken, and aborted: its activation is
    // released and nothing attached.
    expect(page.log).toEqual([
      "open row-delete a",
      "prepare row-delete tables",
      "abort row-delete",
      "release mca1_1",
      "open audit-badge c",
      "open row-delete a",
    ]);
    release();
    await page.drain();
    expect(page.attached.map((row) => row.input.entry.programId)).toEqual([
      "audit-badge",
      "row-delete",
    ]);
    expect(page.controller.status().runningSelectionId).toBe(
      page.holder.installed!.selection.selectionId,
    );
  });
});

describe("attached programs across native reveals", () => {
  it("settles a reveal: removed programs detach, and a program whose revision changed restarts fresh at the new one", async () => {
    const page = harness();
    page.install([deleteButton(), rowBadge()]);
    await page.drain();
    page.log.length = 0;
    // The release's selection drops the badge and moves the delete program to another revision:
    // the old revision never settles on the new base.
    page.reveal("b3:image-2", [deleteButton({ revisionId: OTHER_REVISION })]);
    expect(page.log).toEqual([
      "detach audit-badge",
      "release mca1_1",
      "detach row-delete",
      "release mca1_2",
    ]);
    expect(
      page.controller
        .status()
        .programs.map((row) => [
          row.programId,
          row.revisionId.slice(-1),
          row.phase,
          row.diagnostics.map((d) => d.code),
        ]),
    ).toEqual([["row-delete", "d", "waiting", ["KST_ATTACHED_PROGRAM_START_FAILED"]]]);
    await page.drain();
    expect(page.log.slice(4)).toEqual([
      "open row-delete d",
      "prepare row-delete tables",
      "attach row-delete",
    ]);
    expect(
      page.attached.map((row) => [
        row.input.entry.programId,
        row.detached,
        row.revisionId.slice(-1),
      ]),
    ).toEqual([
      ["audit-badge", true, "c"],
      ["row-delete", true, "a"],
      ["row-delete", false, "d"],
    ]);
    expect(page.controller.status().runningSelectionId).toBe(
      page.holder.installed!.selection.selectionId,
    );
  });

  it("moves a kept program's server route to the installed release: new calls wait for it, in-flight ones finish on the old", async () => {
    const page = harness();
    page.install([deleteButton()]);
    await page.drain();
    const row = page.attached[0]!;
    const inFlight = page.dispatch(row);
    await page.drain();
    page.log.length = 0;
    // A reveal with the same selection: the attachment settles and stays.
    const participant = page.controller.revealParticipant();
    participant.commit();
    participant.settle!();
    expect(page.log).toEqual(["settle row-delete a"]);
    // The page runs the selection already; the release is not installed yet, so a new call waits.
    expect(page.controller.status().runningSelectionId).toBe(
      page.holder.installed!.selection.selectionId,
    );
    const waiting = page.dispatch(row);
    await page.drain();
    expect(page.log.filter((line) => line.startsWith("call"))).toEqual([]);
    // The release installs: the program reopens its exact revision against it.
    page.setImage("b3:image-2");
    page.controller.releaseInstalled();
    await page.drain();
    expect(page.log.slice(1)).toEqual(["open row-delete a", "call mca1_2"]);
    // The old activation is released once its call drained.
    page.held.find((call) => call.activationId === "mca1_1")!.resolve();
    expect(await inFlight).toBe("done mca1_1");
    expect(page.log.at(-1)).toBe("release mca1_1");
    page.held.find((call) => call.activationId === "mca1_2")!.resolve();
    expect(await waiting).toBe("done mca1_2");
    expect(page.attached).toHaveLength(1);
  });

  it("retries a route the installed release refuses transiently, then closes the program, coded, and opens it fresh", async () => {
    let refuse = false;
    const page = harness({
      refuse: () => (refuse ? refused("KST_ATTACHED_REVISION_NOT_EXECUTING") : undefined),
    });
    page.install([deleteButton()]);
    await page.drain();
    const participant = page.controller.revealParticipant();
    participant.commit();
    participant.settle!();
    refuse = true;
    page.log.length = 0;
    page.controller.releaseInstalled();
    await page.drain();
    // Three attempts, then the program closes; the next succession tries a fresh open, refused too.
    expect(page.log).toEqual([
      "open row-delete a",
      "open row-delete a",
      "open row-delete a",
      "detach row-delete",
      "release mca1_1",
      "open row-delete a",
    ]);
    expect(page.attached[0]!.detached).toBe(true);
    expect(
      page.controller
        .status()
        .programs.map((row) => [row.programId, row.phase, row.diagnostics.map((d) => d.code)]),
    ).toEqual([["row-delete", "waiting", ["KST_ATTACHED_REVISION_NOT_EXECUTING"]]]);
    refuse = false;
    page.controller.releaseInstalled();
    await page.drain();
    expect(phases(page)).toEqual([["row-delete", "running"]]);
    expect(page.attached).toHaveLength(2);
  });

  it("keeps a kept program running when a transient route refusal clears on retry", async () => {
    let refusals = 1;
    const page = harness({
      refuse: (_programId) =>
        refusals-- > 0 ? refused("KST_ATTACHED_REVISION_NOT_EXECUTING") : undefined,
    });
    refusals = 0;
    page.install([deleteButton()]);
    await page.drain();
    const row = page.attached[0]!;
    const participant = page.controller.revealParticipant();
    participant.commit();
    participant.settle!();
    refusals = 1;
    const waiting = page.dispatch(row);
    page.log.length = 0;
    page.controller.releaseInstalled();
    await page.drain();
    expect(page.log).toEqual([
      "open row-delete a",
      "open row-delete a",
      "release mca1_1",
      "call mca1_2",
    ]);
    expect(row.detached).toBe(false);
    expect(phases(page)).toEqual([["row-delete", "running"]]);
    page.held.at(-1)!.resolve();
    expect(await waiting).toBe("done mca1_2");
  });

  // Review: a route answer applies only to the route it was opened for.
  it("drops a late route answer when a succession assigned the program another activation meanwhile", async () => {
    let holding = false;
    const holds: Array<() => void> = [];
    const page = harness({
      gate: () =>
        holding
          ? new Promise<void>((resolve) => {
              holds.push(resolve);
            })
          : Promise.resolve(),
    });
    page.install([deleteButton()]);
    await page.drain();
    const row = page.attached[0]!;
    holding = true;
    const participant = page.controller.revealParticipant();
    participant.commit();
    participant.settle!();
    page.setImage("b3:image-2");
    page.controller.releaseInstalled();
    await page.drain();
    const waiting = page.dispatch(row);
    // The route (R1 on the new release) is in flight; a succession moves the program to R2.
    page.install([deleteButton({ revisionId: OTHER_REVISION })]);
    await page.drain();
    expect(holds).toHaveLength(2);
    page.log.length = 0;
    holds[1]!();
    await page.drain();
    expect(page.log).toEqual([
      "prepare-update row-delete d",
      "begin row-delete",
      "update row-delete d",
      "release mca1_1",
      "call mca1_2",
    ]);
    // The late R1 answer serves nothing: its activation is released and R2's stays.
    holds[0]!();
    await page.drain();
    expect(page.log.slice(5)).toEqual(["release mca1_3"]);
    page.held.at(-1)!.resolve();
    expect(await waiting).toBe("done mca1_2");
    const next = page.dispatch(row);
    await page.drain();
    expect(page.log.at(-1)).toBe("call mca1_2");
    page.held.at(-1)!.resolve();
    await next;
    expect(
      page.controller
        .status()
        .programs.map((program) => [program.revisionId.slice(-1), program.phase]),
    ).toEqual([["d", "running"]]);
  });

  for (const order of ["in order", "out of order"] as const) {
    it(`takes only the latest reveal's route when two reveals' answers arrive ${order}`, async () => {
      let holding = false;
      const holds: Array<() => void> = [];
      const page = harness({
        gate: () =>
          holding
            ? new Promise<void>((resolve) => {
                holds.push(resolve);
              })
            : Promise.resolve(),
      });
      page.install([deleteButton()]);
      await page.drain();
      const row = page.attached[0]!;
      holding = true;
      for (const image of ["b3:image-2", "b3:image-1"]) {
        const participant = page.controller.revealParticipant();
        participant.commit();
        participant.settle!();
        page.setImage(image);
        page.controller.releaseInstalled();
        await page.drain();
      }
      expect(holds).toHaveLength(2);
      const waiting = page.dispatch(row);
      page.log.length = 0;
      const [first, second] =
        order === "in order" ? [holds[0]!, holds[1]!] : [holds[1]!, holds[0]!];
      first();
      await page.drain();
      second();
      await page.drain();
      // Activation ids follow answer order: the first answer is mca1_2, the second mca1_3.
      const latest = order === "in order" ? "mca1_3" : "mca1_2";
      const stale = order === "in order" ? "mca1_2" : "mca1_3";
      expect(page.log).toContain(`release ${stale}`);
      expect(page.log).toContain("release mca1_1");
      expect(page.log.filter((line) => line.startsWith("call"))).toEqual([`call ${latest}`]);
      expect(page.log.filter((line) => line === `release ${latest}`)).toEqual([]);
      page.held.at(-1)!.resolve();
      expect(await waiting).toBe(`done ${latest}`);
    });
  }

  it("holds every attachment across a release without its selection until the read answers, opening nothing", async () => {
    const page = harness();
    page.install([deleteButton(), rowBadge()]);
    await page.drain();
    const row = page.attached.find((one) => one.input.entry.programId === "row-delete")!;
    page.log.length = 0;
    page.bareReveal("b3:image-2");
    const waiting = page.dispatch(row);
    await page.drain();
    // Held: no settlement (the counting port is each attachment's `settle`), no route, no open.
    expect(page.log).toEqual(["hold audit-badge", "hold row-delete"]);
    expect(page.attached.map((one) => one.settled)).toEqual([[], []]);
    expect(phases(page)).toEqual([
      ["audit-badge", "held"],
      ["row-delete", "held"],
    ]);
    // Another bare release while held: still held, still nothing settles.
    page.bareReveal("b3:image-1");
    await page.drain();
    expect(page.log).toEqual(["hold audit-badge", "hold row-delete"]);
    // The answer drops the badge (suspended at the new base: closed, reported) and moves the
    // delete program: it updates in place under its hold, then settles at the moved revision.
    page.answer([deleteButton({ revisionId: OTHER_REVISION })]);
    await page.drain();
    expect(page.log.slice(2)).toEqual([
      "detach audit-badge",
      "release mca1_1",
      "open row-delete d",
      "prepare-update row-delete d",
      "begin row-delete",
      "update row-delete d",
      "release mca1_2",
      "settle row-delete d",
      "unhold row-delete",
      "call mca1_3",
    ]);
    expect(page.reported).toEqual(["KST_ATTACHED_PROGRAM_CONTINUITY_LOST"]);
    expect(phases(page)).toEqual([["row-delete", "running"]]);
    page.held.at(-1)!.resolve();
    expect(await waiting).toBe("done mca1_3");
    expect(page.controller.status().runningSelectionId).toBe(
      page.holder.installed!.selection.selectionId,
    );
  });

  it("continues a held program the answer keeps at its revision, and closes all, reported, on an answer without a selection", async () => {
    const page = harness();
    page.install([deleteButton(), rowBadge()]);
    await page.drain();
    page.log.length = 0;
    page.bareReveal("b3:image-2");
    await page.drain();
    page.answer([deleteButton(), rowBadge()]);
    await page.drain();
    // Each settles with the answer's entry as its hold ends, then reopens its route.
    expect(page.log.slice(2)).toEqual([
      "settle audit-badge c",
      "unhold audit-badge",
      "open audit-badge c",
      "settle row-delete a",
      "unhold row-delete",
      "open row-delete a",
      "release mca1_1",
      "release mca1_2",
    ]);
    expect(page.reported).toEqual([]);
    page.log.length = 0;
    page.bareReveal("b3:image-1");
    page.answer(undefined);
    await page.drain();
    expect(page.log).toEqual([
      "hold audit-badge",
      "hold row-delete",
      "detach audit-badge",
      "release mca1_3",
      "detach row-delete",
      "release mca1_4",
    ]);
    expect(page.reported).toEqual([
      "KST_ATTACHED_PROGRAM_CONTINUITY_LOST",
      "KST_ATTACHED_PROGRAM_CONTINUITY_LOST",
    ]);
    // One settlement each, at the first answer; none while held.
    expect(page.attached.flatMap((one) => one.settled).sort()).toEqual(
      [deleteButton().revisionId, rowBadge().revisionId].sort(),
    );
  });

  it("reports the programs a cold commit without a selection closes", async () => {
    const page = harness();
    page.install([deleteButton()]);
    await page.drain();
    page.log.length = 0;
    page.answer(undefined);
    await page.drain();
    expect(page.log).toEqual(["detach row-delete", "release mca1_1"]);
    expect(page.reported).toEqual(["KST_ATTACHED_PROGRAM_CONTINUITY_LOST"]);
  });

  it("closes a held program, reported, when its update keeps failing transiently", async () => {
    const page = harness({
      refuse: (_programId, revisionId) =>
        revisionId === OTHER_REVISION ? refused("KST_ATTACHED_REVISION_NOT_EXECUTING") : undefined,
    });
    page.install([deleteButton()]);
    await page.drain();
    page.log.length = 0;
    page.bareReveal("b3:image-2");
    page.answer([deleteButton({ revisionId: OTHER_REVISION })]);
    await page.drain();
    // Three held attempts, each refused transiently; then it closes rather than stay held.
    expect(opens(page)).toEqual(["open row-delete d", "open row-delete d", "open row-delete d"]);
    expect(page.log.slice(-2)).toEqual(["detach row-delete", "release mca1_1"]);
    expect(page.reported).toEqual([
      "KST_ATTACHED_REVISION_NOT_EXECUTING",
      "KST_ATTACHMENT_SUCCESSION_ABORTED",
      "KST_ATTACHED_PROGRAM_CONTINUITY_LOST",
    ]);
    expect(phases(page)).toEqual([["row-delete", "waiting"]]);
  });

  const stop = (page: ReturnType<typeof harness>) => {
    page.attached.at(-1)!.detached = true;
    page.attached.at(-1)!.input.onEvent({
      kind: "stopped",
      diagnostic: {
        code: "KST_ATTACHED_PROGRAM_START_FAILED",
        fault: "system",
        message: "superseded",
        repairId: "reload-current-release",
        params: {
          programId: "row-delete",
          revisionId: deleteButton().revisionId,
          reason: "superseded",
          causes: ["KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT"],
        },
      },
    });
  };

  it("reports a stopped program a cold commit drops once, whichever comes first of its removal and a later answer", async () => {
    const page = harness();
    page.install([deleteButton(), rowBadge()]);
    await page.drain();
    stop(page);
    page.answer(undefined);
    // The answer drops it again before the deferred reconcile runs: still reported, once.
    page.answer([rowBadge()]);
    await page.drain();
    expect(page.reported).toEqual(["KST_ATTACHED_PROGRAM_CONTINUITY_LOST"]);
    expect(phases(page)).toEqual([["audit-badge", "running"]]);
  });

  it("keeps a running program an answer selects again before the cold drop closed it, unreported", async () => {
    const page = harness();
    page.install([deleteButton()]);
    await page.drain();
    page.log.length = 0;
    page.answer(undefined);
    page.answer([deleteButton()]);
    await page.drain();
    expect(page.log.filter((line) => line.startsWith("detach"))).toEqual([]);
    expect(page.reported).toEqual([]);
    expect(phases(page)).toEqual([["row-delete", "running"]]);
  });

  it("does not report a cold drop's close of a program whose reopen after a stop failed", async () => {
    let refuse = true;
    const page = harness({
      refuse: () => (refuse ? refused("KST_ATTACHED_REVISION_NOT_EXECUTING") : undefined),
    });
    refuse = false;
    page.install([deleteButton()]);
    await page.drain();
    refuse = true;
    stop(page);
    await page.drain();
    const before = [...page.reported];
    expect(before).toContain("KST_ATTACHMENT_SUCCESSION_ABORTED");
    page.answer(undefined);
    await page.drain();
    expect(page.reported).toEqual(before);
  });

  it("settles every attachment against the restored selection when the reveal fails, and opens nothing", async () => {
    const page = harness();
    page.install([deleteButton(), rowBadge()]);
    await page.drain();
    const running = page.holder.installed!.selection.selectionId;
    page.log.length = 0;
    page.reveal("b3:image-2", [deleteButton({ revisionId: OTHER_REVISION })], true);
    expect(page.log).toEqual(["settle audit-badge c", "settle row-delete a"]);
    await page.drain();
    expect(page.log).toHaveLength(2);
    expect(page.controller.status()).toMatchObject({
      runningSelectionId: running,
      installedSelectionId: running,
    });
    expect(phases(page)).toEqual([
      ["audit-badge", "running"],
      ["row-delete", "running"],
    ]);
  });

  it("opens a stopped attachment again once, and counts its failures afresh", async () => {
    const page = harness();
    page.install([deleteButton()]);
    await page.drain();
    const emit = (event: ProgramAttachmentEventV1) => page.attached.at(-1)!.input.onEvent(event);
    emit({ kind: "environment-failed", diagnostic: failure("KST_INTERPRETED_FORM_UNSUPPORTED") });
    emit({ kind: "environment-failed", diagnostic: failure("KST_INTERPRETED_FORM_UNSUPPORTED") });
    emit({ kind: "environment-failed", diagnostic: failure("TypeError") });
    expect(
      page.controller
        .status()
        .programs[0]!.failures.map((row) => [row.diagnostic.params, row.owners]),
    ).toEqual([
      [expect.objectContaining({ cause: "KST_INTERPRETED_FORM_UNSUPPORTED" }), 2],
      [expect.objectContaining({ cause: "TypeError" }), 1],
    ]);
    expect(page.reported).toEqual([
      "KST_ATTACHED_PROGRAM_OWNER_FAILED",
      "KST_ATTACHED_PROGRAM_OWNER_FAILED",
    ]);
    // A refused callback of a retired run is reported each time as an event, never counted as a
    // failing owner (its environment keeps running); the program keeps running.
    const failures = page.controller.status().programs[0]!.failures;
    const refused = {
      kind: "callback-refused" as const,
      diagnostic: {
        code: "KST_ATTACHED_PROGRAM_RETIRED_CALLBACK" as const,
        fault: "user" as const,
        message: "refused",
        repairId: "repair-attached-program" as const,
        params: {
          programId: "row-delete",
          revisionId: deleteButton().revisionId,
          cause: "KST_INTERPRETER_EVALUATION_INVALID",
        },
      },
    };
    emit(refused);
    emit(refused);
    expect(page.reported).toEqual([
      "KST_ATTACHED_PROGRAM_OWNER_FAILED",
      "KST_ATTACHED_PROGRAM_OWNER_FAILED",
      "KST_ATTACHED_PROGRAM_RETIRED_CALLBACK",
      "KST_ATTACHED_PROGRAM_RETIRED_CALLBACK",
    ]);
    expect(page.controller.status().programs[0]!.failures).toEqual(failures);
    expect(phases(page)).toEqual([["row-delete", "running"]]);
    page.reported.length = 0;

    // A cold replacement stopped it: the activation is released and the program opens again.
    page.attached.at(-1)!.detached = true;
    emit({
      kind: "stopped",
      diagnostic: {
        code: "KST_ATTACHED_PROGRAM_START_FAILED",
        fault: "system",
        message: "superseded",
        repairId: "reload-current-release",
        params: {
          programId: "row-delete",
          revisionId: deleteButton().revisionId,
          reason: "superseded",
          causes: ["KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT"],
        },
      },
    });
    expect(page.log.at(-1)).toBe("release mca1_1");
    page.setImage("b3:image-2");
    await page.drain();
    expect(page.attached).toHaveLength(2);
    expect(phases(page)).toEqual([["row-delete", "running"]]);
    expect(page.controller.status().programs[0]!.failures).toEqual([]);
    // Events of the stopped attachment no longer count.
    page.attached[0]!.input.onEvent({ kind: "environment-failed", diagnostic: failure("late") });
    expect(page.controller.status().programs[0]!.failures).toEqual([]);
  });

  it("counts the live elements refusing an operation, one row per operation and reason", async () => {
    const page = harness();
    page.install([deleteButton()]);
    await page.drain();
    const refusing = (operationId: string, elements: number): ProgramAttachmentEventV1 => ({
      kind: "elements-refused",
      elements,
      diagnostic: {
        code: "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
        fault: "user",
        message: "refused",
        repairId: "repair-attached-program",
        params: {
          programId: "row-delete",
          revisionId: deleteButton().revisionId,
          operationId,
          reason: "no-dispatcher",
        },
      },
    });
    const rows = () =>
      page.controller
        .status()
        .programs[0]!.failures.map((row) => [
          (row.diagnostic.params as { operationId: string }).operationId,
          row.owners,
        ]);
    let changes = 0;
    page.controller.subscribe(() => {
      changes += 1;
    });
    const emit = (event: ProgramAttachmentEventV1) => page.attached.at(-1)!.input.onEvent(event);
    emit(refusing("edit", 2));
    emit(refusing("edit", 3));
    emit(refusing("other", 1));
    expect(rows()).toEqual([
      ["edit", 3],
      ["other", 1],
    ]);
    // Reported once per row; an unchanged count publishes nothing.
    expect(page.reported).toEqual([
      "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
      "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
    ]);
    const published = changes;
    emit(refusing("edit", 3));
    expect(changes).toBe(published);
    // None left: the row goes.
    emit(refusing("edit", 0));
    expect(rows()).toEqual([["other", 1]]);
    expect(phases(page)).toEqual([["row-delete", "running"]]);
  });

  it("reports each interpreted continuity close or reopen as an event, never a failing owner", async () => {
    const page = harness();
    page.install([deleteButton()]);
    await page.drain();
    const continuity = (
      phase: "refresh" | "placement",
      cause: AttachmentContinuityCauseV1,
    ): ProgramAttachmentEventV1 => ({
      kind: "environment-failed",
      diagnostic: {
        code: "KST_ATTACHED_PROGRAM_CONTINUITY_LOST",
        fault: "user",
        message: "closed",
        repairId: null,
        params: { programId: "row-delete", revisionId: deleteButton().revisionId, phase, cause },
      },
    });
    const emit = (event: ProgramAttachmentEventV1) => page.attached.at(-1)!.input.onEvent(event);
    // A re-run host's environment reopened fresh, a held host's closed unclaimed, and placements
    // reopened at a repeated element: each reported every time, none a standing row.
    for (const event of [
      continuity("refresh", "host-rerun"),
      continuity("refresh", "host-rerun"),
      continuity("refresh", "host-dropped"),
      continuity("refresh", "host-dropped"),
      continuity("placement", "repeated-element"),
      continuity("placement", "repeated-element"),
    ])
      emit(event);
    expect(page.reported).toEqual(
      Array.from({ length: 6 }, () => "KST_ATTACHED_PROGRAM_CONTINUITY_LOST"),
    );
    expect(page.controller.status().programs[0]!.failures).toEqual([]);
    expect(phases(page)).toEqual([["row-delete", "running"]]);
    // An ordinary failure still counts as a failing owner.
    emit({ kind: "environment-failed", diagnostic: failure("Error") });
    expect(page.controller.status().programs[0]!.failures).toHaveLength(1);
  });
});

describe("attached-program calls across an in-place update", () => {
  it("completes a held call on its revision's activation, sends new calls to the next, and releases the old one after the drain", async () => {
    const page = harness();
    page.install([deleteButton()]);
    await page.drain();
    const row = page.attached[0]!;
    const first = page.dispatch(row);
    await page.drain();
    expect(page.log.at(-1)).toBe("call mca1_1");

    page.install([deleteButton({ revisionId: OTHER_REVISION })]);
    await page.drain();
    expect(page.log.slice(-2)).toEqual(["begin row-delete", "update row-delete d"]);
    // R1 still has a call in flight: not released yet. The page reports it draining.
    expect(page.log.filter((line) => line.startsWith("release"))).toEqual([]);
    expect(page.controller.status().draining).toEqual([
      { programId: "row-delete", activationId: "mca1_1", calls: 1 },
    ]);
    // The wire form owns under the host's codec.
    expect(
      ownProjectBrowserAttachmentStatusV1(
        projectBrowserAttachmentStatusV1(page.controller.status()),
      ),
    ).toMatchObject({
      programs: [{ programId: "row-delete", revisionId: OTHER_REVISION, phase: "running" }],
      draining: [{ programId: "row-delete", calls: 1 }],
    });
    const second = page.dispatch(row);
    await page.drain();
    expect(page.log.at(-1)).toBe("call mca1_2");

    page.held.find((call) => call.activationId === "mca1_1")!.resolve();
    expect(await first).toBe("done mca1_1");
    expect(page.log.at(-1)).toBe("release mca1_1");
    expect(page.controller.status().draining).toEqual([]);
    page.held.find((call) => call.activationId === "mca1_2")!.resolve();
    expect(await second).toBe("done mca1_2");

    // `pagehide`: the running activation (and any still draining or prepared) go at once, with keepalive.
    void page.dispatch(row);
    await page.drain();
    page.controller.releaseAll();
    expect(page.log.at(-1)).toBe("release mca1_2 keepalive");
  });
});

describe("the support tables a client revision carries", () => {
  const ref = (siteId: string) => ({
    container: {
      kind: "declaration",
      declaration: { scope: "module", modulePath: "app/main.tsx", localName: "Orders" },
    },
    siteId,
  });
  const row = (slot: string) => ({
    slot,
    table: {
      revision: 2,
      hosts: [],
      anchors: [
        {
          ref: ref("s14"),
          host: 1,
          element: 2,
          before: { placement: "static-sibling" },
          after: { placement: "parent-tail" },
          handlers: [
            { event: "onClick", handler: 0 },
            { event: "onInput", refused: "spread" },
          ],
        },
        {
          ref: ref("s11"),
          host: null,
          element: null,
          before: { refused: "value-position" },
          after: { refused: "value-position" },
          handlers: [],
        },
      ],
    },
  });

  it("admits the compiler's rows by slot and refuses unordered slots, foreign placements and malformed refs", () => {
    expect(ownAttachmentSupportV1(undefined)).toBeUndefined();
    const tables = ownAttachmentSupportV1([row("app/a.tsx#A"), row("app/main.tsx#Orders")])!;
    expect([...tables.keys()]).toEqual(["app/a.tsx#A", "app/main.tsx#Orders"]);
    expect(tables.get("app/main.tsx#Orders")!.anchors[0]).toEqual({
      ref: ref("s14"),
      host: 1,
      element: 2,
      before: { placement: "static-sibling" },
      after: { placement: "parent-tail" },
      handlers: [
        { event: "onClick", handler: 0 },
        { event: "onInput", refused: "spread" },
      ],
    });
    expect(() => ownAttachmentSupportV1([row("app/main.tsx#Orders"), row("app/a.tsx#A")])).toThrow(
      /slot/,
    );
    const bad = row("app/a.tsx#A");
    (bad.table.anchors[0]!.after as { placement: string }).placement = "fragment-sibling";
    expect(() => ownAttachmentSupportV1([bad])).toThrow(/after/);
    const badRef = row("app/a.tsx#A");
    (badRef.table.anchors[0] as { ref: unknown }).ref = { siteId: "s14" };
    expect(() => ownAttachmentSupportV1([badRef])).toThrow(/ref/);
  });
});

describe("attached-program program styles", () => {
  const operationRefused = (entry: AttachmentEntryV1): AttachmentPageDiagnosticV1 => ({
    code: "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
    fault: "user",
    message: "refused",
    repairId: "repair-attached-program",
    params: {
      programId: entry.programId,
      revisionId: entry.revisionId,
      operationId: "badge",
      reason: "unknown-anchor",
    },
  });
  async function styled(options: Parameters<typeof harness>[0] = {}) {
    const styles = createProgramStyleRegistry();
    const sheet = new Sheet();
    (
      await styles.prepareRelease(sheet, index(), async () => {
        throw new Error("no refresh");
      })
    ).commit();
    const page = harness({
      ...options,
      styles,
      stylesFor: (programId, revisionId) =>
        payload([
          programId === "audit-badge"
            ? entry("h-4", 3)
            : revisionId === OTHER_REVISION
              ? entry("rotate-12", 2)
              : entry("w-13"),
        ]),
    });
    return { page, sheet };
  }

  it("inserts a program's rules before it attaches, swaps them on an in-place update and deletes them with the program", async () => {
    const { page, sheet } = await styled();
    page.install([deleteButton(), rowBadge()]);
    await page.drain();
    expect(sheet.text()).toEqual([entry("w-13").css, entry("h-4", 3).css]);
    page.install([deleteButton({ revisionId: OTHER_REVISION }), rowBadge()]);
    await page.drain();
    expect(page.log).toContain("update row-delete d");
    expect(sheet.text()).toEqual([entry("rotate-12", 2).css, entry("h-4", 3).css]);
    page.install([rowBadge()]);
    await page.drain();
    expect(sheet.text()).toEqual([entry("h-4", 3).css]);
  });

  it("commits an update's styles with the replace that takes its place", async () => {
    const { page, sheet } = await styled({
      begin: (entry) => (entry.revisionId === OTHER_REVISION ? updateRefused(entry) : undefined),
    });
    page.install([deleteButton()]);
    await page.drain();
    page.install([deleteButton({ revisionId: OTHER_REVISION })]);
    await page.drain();
    expect(page.log).toContain("begin-refused row-delete");
    expect(phases(page)).toEqual([["row-delete", "running"]]);
    expect(sheet.text()).toEqual([entry("rotate-12", 2).css]);
  });

  it("rolls back an update's styles when the replace that takes its place cannot prepare", async () => {
    const { page, sheet } = await styled({
      begin: (entry) => (entry.revisionId === OTHER_REVISION ? updateRefused(entry) : undefined),
      refusePrepare: (entry) =>
        entry.revisionId === OTHER_REVISION ? operationRefused(entry) : undefined,
    });
    page.install([deleteButton()]);
    await page.drain();
    page.install([deleteButton({ revisionId: OTHER_REVISION })]);
    await page.drain();
    expect(phases(page)).toEqual([["row-delete", "refused"]]);
    // Neither the refused revision's class nor the detached predecessor's remains counted.
    expect(sheet.text()).toEqual([]);
  });

  it("detaches only the program whose class a committed release cannot style, coded, and reopens it in that epoch", async () => {
    const themeRefusal = {
      code: "KST_CATALOG_THEME_MISSING",
      fault: "user" as const,
      message: "bg-primary needs the catalog theme",
      repair: { id: "import-catalog-theme" },
    };
    let epochId = "epoch-1";
    const styles = createProgramStyleRegistry();
    (
      await styles.prepareRelease(new Sheet(), index(), async () => {
        throw new Error("no refresh");
      })
    ).commit();
    const page = harness({
      styles,
      stylesFor: (programId) =>
        payload([programId === "audit-badge" ? entry("h-4", 3) : entry("bg-primary")], epochId),
      // In the new epoch the server refuses the program's open the same way.
      refuse: (programId) =>
        epochId === "epoch-2" && programId === "row-delete"
          ? { revision: 1, kind: "refused", diagnostics: [themeRefusal] }
          : undefined,
    });
    page.install([deleteButton(), rowBadge()]);
    await page.drain();
    const successor = new Sheet();
    const release = await styles.prepareRelease(
      successor,
      index("epoch-2"),
      async (epoch, classes) => {
        if (classes.includes("bg-primary")) throw new ProgramStyleRefusal([themeRefusal]);
        return { ...payload(classes.map((name) => entry(name, 3))), epochId: epoch };
      },
    );
    epochId = "epoch-2";
    release.commit();
    expect(page.log).toContain("detach row-delete");
    expect(page.log).not.toContain("detach audit-badge");
    expect(page.reported).toContain("KST_CATALOG_THEME_MISSING");
    page.controller.releaseInstalled();
    await page.drain();
    expect(phases(page).sort()).toEqual([
      ["audit-badge", "running"],
      ["row-delete", "refused"],
    ]);
    expect(
      page.controller.status().programs.find((row) => row.programId === "row-delete")?.diagnostics,
    ).toEqual([expect.objectContaining({ code: "KST_CATALOG_THEME_MISSING" })]);
    expect(successor.text()).toEqual([entry("h-4", 3).css]);
  });
});
