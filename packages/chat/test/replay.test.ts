/**
 * A tool result read as status, codes and rendered, compared with a recorded one, and a held
 * call's recorded answer.
 */
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  differences,
  outcomeOf,
  replayCallFor,
  replayNote,
  withRetiredCodes,
  type ReplayCallViewV1,
} from "../src/replay";

test("a result reads as its status, its codes once each and its render outcome", () => {
  assert.deepEqual(outcomeOf({ isError: false, structuredContent: { outcome: "read" } }), {
    status: "read",
    codes: [],
  });
  assert.deepEqual(
    outcomeOf({
      structuredContent: {
        status: "drafted",
        diagnostics: [{ code: "KST_TYPE_ERROR" }, { code: "KST_TYPE_ERROR" }],
      },
    }),
    { status: "refused", codes: ["KST_TYPE_ERROR"] },
  );
  assert.deepEqual(outcomeOf({ structuredContent: { status: "drafted", diagnostics: [] } }), {
    status: "drafted",
    codes: [],
  });
  assert.deepEqual(
    outcomeOf({
      structuredContent: {
        status: "saved",
        diagnostics: [],
        rendered: { outcome: "not-observed", reason: "timeout", pages: [] },
      },
    }),
    { status: "saved", codes: [], rendered: { outcome: "not-observed", reason: "timeout" } },
  );
  assert.deepEqual(
    outcomeOf({
      structuredContent: {
        outcome: "refused",
        diagnostics: [{ code: "KST_GUIDANCE_TOPIC_NOT_FOUND" }],
      },
    }),
    { status: "refused", codes: ["KST_GUIDANCE_TOPIC_NOT_FOUND"] },
  );
  assert.deepEqual(
    outcomeOf({
      structuredContent: {
        status: "drafted",
        diagnostics: [
          { code: "KST_TYPE_ERROR" },
          { code: "KST_TEST_UNKNOWN" },
          { code: "KST_TYPE_ERROR" },
        ],
      },
    }),
    { status: "refused", codes: ["KST_TEST_UNKNOWN", "KST_TYPE_ERROR"] },
  );
  assert.deepEqual(outcomeOf({ isError: true }), { status: "error", codes: [] });
  assert.deepEqual(outcomeOf({}), { status: "ok", codes: [] });
});

test("an app_act's refused steps and early end read as codes, so a step that ran otherwise differs", () => {
  const acted = (steps: unknown[], ended = "completed") => ({
    structuredContent: { outcome: "ok", ended, steps, log: { entries: [] } },
  });
  // Recorded: the click was covered and did nothing; replayed: it ran.
  const recorded = outcomeOf(
    acted([
      { kind: "click", outcome: "target-covered", target: "Actions for Energy data platform" },
    ]),
  );
  assert.deepEqual(recorded, { status: "ok", codes: ["step-1:target-covered"] });
  const replayed = outcomeOf(
    acted([{ kind: "click", outcome: "ok", target: "Actions for Energy data platform" }]),
  );
  assert.deepEqual(replayed, { status: "ok", codes: [] });
  assert.deepEqual(differences(recorded, replayed), ["codes"]);
  assert.deepEqual(
    outcomeOf(
      acted(
        [
          { kind: "click", outcome: "ok" },
          { kind: "press", outcome: "target-stale" },
        ],
        "interrupted-by-user",
      ),
    ).codes,
    ["ended:interrupted-by-user", "step-2:target-stale"],
  );
});

test("a step a replay answered with its recorded refusal agrees on its code, and its row notes it was not run", () => {
  const recorded = { status: "ok", codes: ["step-2:target-covered"] };
  const replayed = outcomeOf({
    structuredContent: {
      outcome: "ok",
      ended: "completed",
      steps: [
        { kind: "fill", outcome: "ok" },
        {
          kind: "click",
          outcome: "target-covered",
          detail: "covered by html.dark",
          replayed: true,
        },
      ],
    },
  });
  assert.deepEqual(replayed, { status: "ok", codes: ["step-2:target-covered"], replayed: [2] });
  assert.deepEqual(differences(recorded, replayed), []);
  assert.equal(replayNote(recorded, replayed), "Step 2's failure replayed, not reproduced");
  // Beside another note, in one.
  assert.equal(
    replayNote(
      { codes: ["ended:document-replaced", "step-2:target-covered"] },
      { ...replayed, codes: ["step-2:target-covered"] },
    ),
    "Ended differently: document-replaced → completed; step 2's failure replayed, not reproduced",
  );
});

test("a replayed result differs only on the fields the record states", () => {
  const saved = { status: "saved", codes: [], rendered: { outcome: "shown" } };
  assert.deepEqual(
    differences({ status: "saved", codes: [], rendered: { outcome: "shown" } }, saved),
    [],
  );
  assert.deepEqual(
    differences(
      { status: "refused", codes: ["KST_TYPE_ERROR"], rendered: { outcome: "partly-shown" } },
      saved,
    ),
    ["status", "codes"],
  );
  assert.deepEqual(differences({ codes: [] }, { status: "refused", codes: [] }), []);
});

test("a difference describing only the person's tab or navigation is a note, not a divergence", () => {
  // The person's tab showed the save in the recording; the replay's tab is on another page.
  const recorded = { status: "saved", codes: [], rendered: { outcome: "shown" } };
  const replayed = { status: "saved", codes: [], rendered: { outcome: "not-shown" } };
  assert.deepEqual(differences(recorded, replayed), []);
  assert.equal(replayNote(recorded, replayed), "Rendered differently: shown → not-shown");
  // A reason reads after its outcome; a replay without render evidence reads `none`.
  const timedOut = { rendered: { outcome: "not-observed", reason: "timeout" } };
  assert.deepEqual(differences(timedOut, { status: "saved", codes: [] }), []);
  assert.equal(
    replayNote(timedOut, { status: "saved", codes: [] }),
    "Rendered differently: not-observed (timeout) → none",
  );
  // The person's navigation replaced the page an app_observe ran on; the replay's run completed.
  const replaced = { status: "ok", codes: ["ended:document-replaced"] };
  assert.deepEqual(differences(replaced, { status: "ok", codes: [] }), []);
  assert.equal(
    replayNote(replaced, { status: "ok", codes: [] }),
    "Ended differently: document-replaced → completed",
  );
  assert.equal(
    replayNote({ status: "ok", codes: [] }, { status: "ok", codes: ["ended:interrupted-by-user"] }),
    "Ended differently: completed → interrupted-by-user",
  );
  // A step that ran otherwise stays a divergence on `codes`; the ending beside it is still noted.
  const cut = { status: "ok", codes: ["ended:interrupted-by-user", "step-2:target-stale"] };
  assert.deepEqual(differences(cut, { status: "ok", codes: [] }), ["codes"]);
  assert.equal(
    replayNote(cut, { status: "ok", codes: [] }),
    "Ended differently: interrupted-by-user → completed",
  );
  // Another field differing is a divergence on that field alone, and the note stays.
  const refused = { status: "refused", codes: [], rendered: { outcome: "not-shown" } };
  assert.deepEqual(differences(recorded, refused), ["status"]);
  assert.equal(replayNote(recorded, refused), "Rendered differently: shown → not-shown");
  // Both note fields read in one note.
  assert.equal(
    replayNote(
      { codes: ["ended:document-replaced"], rendered: { outcome: "shown" } },
      { status: "ok", codes: [], rendered: { outcome: "not-shown" } },
    ),
    "Rendered differently: shown → not-shown; ended differently: document-replaced → completed",
  );
  // Equal note fields, or a record that states neither, note nothing.
  assert.equal(replayNote(recorded, { ...replayed, rendered: { outcome: "shown" } }), undefined);
  assert.equal(
    replayNote(replaced, { status: "ok", codes: ["ended:document-replaced"] }),
    undefined,
  );
  assert.equal(replayNote({ status: "saved" }, replayed), undefined);
  assert.equal(
    replayNote({ status: "ok" }, { status: "ok", codes: ["ended:document-replaced"] }),
    undefined,
  );
  assert.equal(replayNote(undefined, replayed), undefined);
});

test("a tool call id names the view's call by its issued id, Pi's item id tail or not", () => {
  const call = (id: string, callId: string, answer?: ReplayCallViewV1["answer"]) => ({
    id,
    callId,
    turn: 1,
    tool: "ask_questions",
    ...(answer === undefined ? {} : { answer }),
  });
  const view = {
    calls: [
      call("t1.s1", "call_t1_m1_c1"),
      call("t1.s2", "call_t1_m1_c2", { skipped: true }),
      call("t1.s11", "call_t1_m1_c11", { cancelled: true }),
    ],
  };
  assert.equal(replayCallFor(view, "call_t1_m1_c2|fc_t1_m1_c2")?.id, "t1.s2");
  assert.deepEqual(replayCallFor(view, "call_t1_m1_c2")?.answer, { skipped: true });
  // `c1` is not a prefix match of `c11`.
  assert.equal(replayCallFor(view, "call_t1_m1_c11|fc_t1_m1_c11")?.id, "t1.s11");
  assert.equal(replayCallFor(view, "call_t3_m1_c1"), undefined);
  assert.equal(replayCallFor(view, "t1.s2"), undefined);
  assert.equal(replayCallFor(view, "toolu_01|x"), undefined);
});

test("a recorded code Karst no longer defines is no divergence, and the row notes it", () => {
  // Recorded before the read notice went; today the same read returns no code.
  const registered = (code: string) => code === "KST_TYPE_ERROR";
  const recorded = withRetiredCodes(
    { status: "read", codes: ["KST_READ_INSIDE_TEMPLATE_INSTANCE"] },
    registered,
  );
  assert.deepEqual(recorded.retired, ["KST_READ_INSIDE_TEMPLATE_INSTANCE"]);
  const replayed = { status: "read", codes: [] };
  assert.deepEqual(differences(recorded, replayed), []);
  assert.equal(
    replayNote(recorded, replayed),
    "KST_READ_INSIDE_TEMPLATE_INSTANCE is no longer in Karst",
  );
  // Unmarked, the same recording diverges.
  assert.deepEqual(
    differences({ status: "read", codes: ["KST_READ_INSIDE_TEMPLATE_INSTANCE"] }, replayed),
    ["codes"],
  );
  // A registered code still compares, beside a retired one; step and `ended:` codes are never
  // retired; a record with none retired is returned as it is.
  const mixed = withRetiredCodes(
    { status: "refused", codes: ["KST_OLD_NOTICE", "KST_TYPE_ERROR", "step-1:target-covered"] },
    registered,
  );
  assert.deepEqual(mixed.retired, ["KST_OLD_NOTICE"]);
  assert.deepEqual(
    differences(mixed, { status: "refused", codes: ["KST_TYPE_ERROR", "step-1:target-covered"] }),
    [],
  );
  assert.deepEqual(differences(mixed, { status: "refused", codes: ["step-1:target-covered"] }), [
    "codes",
  ]);
  const kept = { status: "ok", codes: ["KST_TYPE_ERROR", "ended:document-replaced"] };
  assert.equal(withRetiredCodes(kept, registered), kept);
  assert.equal(
    replayNote(withRetiredCodes({ codes: ["KST_A", "KST_B"] }, registered), {
      status: "ok",
      codes: [],
    }),
    "KST_A, KST_B are no longer in Karst",
  );
});
