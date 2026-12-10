// A streamed call's preview question as the tool row reads and answers it: the admission model
// (grouped labels, "Already allowed", the full count Allow covers), the forms' prefill and carry
// across a replaced question, readiness, the `answer_preview` command and its outcome.
import { describe, expect, it } from "vitest";

import { choicesOf, selectOption, selectRename } from "../src/misfit-choices";
import {
  answerPreviewCommand,
  carryMisfitSelections,
  carryPreviewSelections,
  previewAdmissionView,
  previewAnswerOutcome,
  previewLabelGroups,
  previewShapeAnswers,
  previewShapeReady,
  seedPreviewSelections,
  sendPreviewAnswer,
} from "../src/preview-question";
import {
  HELM_PREVIEW_QUESTION_LABELS_MAX,
  ownHelmCommandRequestV1,
  ownHelmQuestion,
  type HelmPreviewQuestion,
} from "../src/protocol";

const identity = {
  kind: "preview",
  toolCallId: "call-1",
  sessionId: "session-1",
  placement: "chat",
} as const;
const preview = (questionId: string, body: object): HelmPreviewQuestion =>
  ownHelmQuestion({ ...identity, questionId, ...body }) as HelmPreviewQuestion;
const decodes = (command: unknown) =>
  expect(ownHelmCommandRequestV1({ id: "c", command }).command).toEqual(command);

const archived = {
  id: "enum/Todo/status/archived",
  kind: "enum" as const,
  entity: "Todo",
  field: "status",
  value: "archived",
  rows: 3,
  options: [
    { action: "map-value" as const, to: "open", rows: 3 },
    { action: "map-value" as const, to: "done", rows: 3 },
    { action: "delete-rows" as const, rows: 3 },
  ],
};
const note = {
  id: "not-null/Todo/note",
  kind: "not-null" as const,
  entity: "Todo",
  field: "note",
  rows: 1,
  options: [{ action: "set-value" as const, input: "string" as const, rows: 1 }],
};
const title = {
  id: "rename/field/Todo/title",
  kind: "field" as const,
  entity: "Todo",
  from: "title",
  options: [{ action: "rename" as const, to: "name" }, { action: "unrelated" as const }],
};
const todo = {
  id: "rename/entity/Todo",
  kind: "entity" as const,
  from: "Todo",
  options: [{ action: "rename" as const, to: "Task" }, { action: "unrelated" as const }],
};

const element = (path: string, site: string, name?: string) => ({
  kind: "element",
  path,
  site,
  ...(name === undefined ? {} : { name }),
});

describe("the admission part of a preview question", () => {
  it("groups subjects by path, lists what is already allowed, and asks the rest", () => {
    const question = preview("e:2", {
      admission: {
        reasons: ["removes-authored-objects"],
        allowed: [element("src/home.tsx", "e1", "Home")],
        asked: [
          element("src/home.tsx", "e4", "Home"),
          { kind: "declaration", path: "src/list.tsx", name: "RecordList" },
          { kind: "binding", path: "src/home.tsx", site: "e5", event: "onClick", name: "Home" },
          { kind: "file", path: "src/old.tsx" },
        ],
        more: 0,
        total: 4,
      },
    });
    expect(previewAdmissionView(question.admission!)).toEqual({
      sentence: "This change needs your OK to remove code.",
      allowed: [{ path: "src/home.tsx", items: ["element `e1` in `Home`"] }],
      askedHeading: "Also removes",
      asked: [
        {
          path: "src/home.tsx",
          items: ["element `e4` in `Home`", "`onClick` binding `e5` in `Home`"],
        },
        { path: "src/list.tsx", items: ["`RecordList`"] },
        { path: "src/old.tsx", items: ["the whole file"] },
      ],
      more: null,
      cover: "Allow covers the 4 listed.",
    });
  });

  it("words every reason, a callable's new edge and an untraced gap", () => {
    expect(
      previewLabelGroups([
        {
          kind: "callable",
          path: "src/api.ts",
          name: "save",
          edge: { kind: "fetch", subject: "https://x.test" },
        },
        { kind: "gap", path: "src/api.ts", name: "dynamic-import" },
      ]),
    ).toEqual([
      {
        path: "src/api.ts",
        items: ["`save` gains fetch `https://x.test`", "untraced: dynamic-import"],
      },
    ]);
    const view = previewAdmissionView({
      reasons: ["external-auth-effect-widening", "impact-gaps-relevant"],
      allowed: [],
      asked: [{ kind: "gap", path: "src/api.ts", name: "dynamic-import" }],
      more: 0,
      total: 1,
    });
    expect(view.sentence).toBe(
      "This change needs your OK to give code new external effects, and to change code whose impact Karst cannot trace.",
    );
    expect(view.askedHeading).toBe("Affects");
    expect(view.cover).toBe("Allow covers the one listed.");
  });

  it("states the full count beyond the labels shown as part of what Allow covers (Q30)", () => {
    const asked = Array.from({ length: HELM_PREVIEW_QUESTION_LABELS_MAX }, (_, index) =>
      element("src/home.tsx", `e${String(index)}`, "Home"),
    );
    const question = preview("e:1", {
      admission: {
        reasons: ["blast-radius-budget-exceeded"],
        allowed: [],
        asked,
        more: 6,
        total: 70,
      },
    });
    const view = previewAdmissionView(question.admission!);
    expect(view.asked[0]!.items).toHaveLength(64);
    expect(view.more).toBe("and 6 more");
    expect(view.cover).toBe("Allow covers all 70: the 64 listed and 6 more not listed.");
  });
});

describe("answering a preview question", () => {
  const admission = {
    reasons: ["removes-authored-objects"],
    allowed: [],
    asked: [element("src/home.tsx", "e4", "Home")],
    more: 0,
    total: 1,
  };

  it("sends consent exactly when the question asks admission", () => {
    const question = preview("e:1", { admission });
    const draft = seedPreviewSelections(question);
    const answers = previewShapeAnswers(draft);
    expect(previewShapeReady(question, answers)).toBe(true);
    // Allow or Don't allow must be pressed: no consent, no command.
    expect(answerPreviewCommand(question, answers)).toBeNull();
    for (const consent of [true, false]) {
      const command = answerPreviewCommand(question, { ...answers, consent });
      expect(command).toEqual({ type: "answer_preview", questionId: "e:1", consent });
      decodes(command);
    }
    // A question that asks no admission takes no consent.
    const shapeOnly = preview("e:2", {
      shape: { renameQuestions: [title], renames: {} },
    });
    expect(
      answerPreviewCommand(shapeOnly, {
        consent: true,
        choices: {},
        renames: { [title.id]: { action: "unrelated" } },
      }),
    ).toBeNull();
  });

  it("needs a choice per listed misfit before Allow or Don't allow, and carries it with either", () => {
    const question = preview("e:3", {
      admission,
      shape: { misfits: [archived, note], prefilledChoices: {} },
    });
    let draft = seedPreviewSelections(question);
    expect(previewShapeReady(question, previewShapeAnswers(draft))).toBe(false);
    expect(answerPreviewCommand(question, { ...previewShapeAnswers(draft), consent: false })).toBe(
      null,
    );
    draft = {
      ...draft,
      misfitSelections: selectOption(selectOption(draft.misfitSelections, archived, 2), note, 0),
    };
    // A typed value must be valid: an empty string is no answer yet.
    expect(previewShapeReady(question, previewShapeAnswers(draft))).toBe(false);
    draft = {
      ...draft,
      misfitSelections: { ...draft.misfitSelections, [note.id]: { option: 0, text: "x" } },
    };
    const command = answerPreviewCommand(question, {
      ...previewShapeAnswers(draft),
      consent: false,
    });
    expect(command).toEqual({
      type: "answer_preview",
      questionId: "e:3",
      consent: false,
      choices: {
        [archived.id]: { action: "delete-rows" },
        [note.id]: { action: "set-value", value: "x" },
      },
    });
    decodes(command);
  });

  it("starts the misfit form from the prefilled choices, so the prefill alone answers", () => {
    const prefilledChoices = {
      [archived.id]: { action: "map-value" as const, to: "done" },
      [note.id]: { action: "set-value" as const, value: "n/a" },
    };
    const question = preview("e:4", { shape: { misfits: [archived, note], prefilledChoices } });
    const draft = seedPreviewSelections(question);
    expect({ ...draft.misfitSelections }).toEqual({
      [archived.id]: { option: 1, text: "" },
      [note.id]: { option: 0, text: "n/a" },
    });
    const command = answerPreviewCommand(question, previewShapeAnswers(draft));
    expect(command).toEqual({
      type: "answer_preview",
      questionId: "e:4",
      choices: prefilledChoices,
    });
    decodes(command);
  });

  it("starts the rename form from earlier answers, and answers exactly the listed questions", () => {
    const question = preview("e:5", {
      shape: {
        renameQuestions: [title, todo],
        renames: { [title.id]: { action: "rename", to: "name" } },
      },
    });
    let draft = seedPreviewSelections(question);
    expect({ ...draft.renameSelections }).toEqual({ [title.id]: 0 });
    expect(previewShapeAnswers(draft)).toEqual({ choices: {}, renames: null });
    expect(answerPreviewCommand(question, previewShapeAnswers(draft))).toBeNull();
    draft = { ...draft, renameSelections: selectRename(draft.renameSelections, todo, 1) };
    const command = answerPreviewCommand(question, previewShapeAnswers(draft));
    expect(command).toEqual({
      type: "answer_preview",
      questionId: "e:5",
      renames: { [title.id]: { action: "rename", to: "name" }, [todo.id]: { action: "unrelated" } },
    });
    decodes(command);
  });
});

describe("a question replaced while the person answers", () => {
  it("keeps the person's picks for ids still listed, by option, over the new prefill", () => {
    const first = preview("e:1", { shape: { misfits: [archived, note], prefilledChoices: {} } });
    let picked = seedPreviewSelections(first);
    picked = {
      ...picked,
      misfitSelections: {
        [archived.id]: { option: 1, text: "" },
        [note.id]: { option: 0, text: "half typ" },
      },
    };
    // The newer question drops `note`, reorders `archived`'s options and prefills another choice.
    const reordered = {
      ...archived,
      rows: 4,
      options: [archived.options[2]!, archived.options[1]!],
    };
    const second = preview("e:2", {
      shape: {
        misfits: [reordered],
        prefilledChoices: { [archived.id]: { action: "delete-rows" } },
      },
    });
    const carried = seedPreviewSelections(second, picked);
    expect({ ...carried.misfitSelections }).toEqual({ [archived.id]: { option: 1, text: "" } });
    expect(choicesOf(carried.misfits, carried.misfitSelections)).toEqual({
      [archived.id]: { action: "map-value", to: "done" },
    });
    // A pick whose option the newer question no longer offers falls back to its prefill.
    const narrowed = { ...archived, options: [archived.options[2]!] };
    expect({
      ...carryMisfitSelections(picked.misfits, picked.misfitSelections, [narrowed]),
    }).toEqual({});
    const third = preview("e:3", {
      shape: {
        misfits: [narrowed],
        prefilledChoices: { [archived.id]: { action: "delete-rows" } },
      },
    });
    expect({ ...seedPreviewSelections(third, picked).misfitSelections }).toEqual({
      [archived.id]: { option: 0, text: "" },
    });
  });

  it("passes on only the person's picks, not a prefill the newer question may have replaced", () => {
    const first = preview("e:1", {
      shape: {
        misfits: [archived],
        prefilledChoices: { [archived.id]: { action: "delete-rows" } },
      },
    });
    const kept = carryPreviewSelections(first, undefined);
    expect({ ...kept.misfitSelections }).toEqual({});
    const second = preview("e:2", {
      shape: {
        misfits: [archived],
        prefilledChoices: { [archived.id]: { action: "map-value", to: "open" } },
      },
    });
    expect({ ...seedPreviewSelections(second, kept).misfitSelections }).toEqual({
      [archived.id]: { option: 0, text: "" },
    });
  });

  it("keeps rename picks for questions still listed", () => {
    const first = preview("e:1", { shape: { renameQuestions: [title, todo], renames: {} } });
    const picked = {
      ...seedPreviewSelections(first),
      renameSelections: { [title.id]: 1, [todo.id]: 0 },
    };
    const second = preview("e:2", {
      shape: {
        renameQuestions: [{ ...title, options: [title.options[1]!, title.options[0]!] }],
        renames: {},
      },
    });
    expect({ ...seedPreviewSelections(second, picked).renameSelections }).toEqual({
      [title.id]: 0,
    });
  });
});

describe("the reply to an answer", () => {
  const ok = (data: unknown) =>
    ({
      ok: true as const,
      response: { id: "c", ok: true as const, command: "answer_preview" as const, data },
    }) as never;

  it("is taken only when the reply says so, and a refusal shows its own words", () => {
    const failureText = () =>
      "KST_PREVIEW_ANSWER_NOT_RECORDED: a newer question about the call replaced the one it answers";
    expect(previewAnswerOutcome(ok({ status: "taken" }), failureText)).toEqual({ kind: "taken" });
    expect(previewAnswerOutcome(ok({ status: "saved" }), failureText)).toEqual({
      kind: "refused",
      message: "The answer reply is malformed",
    });
    expect(previewAnswerOutcome(ok(undefined), failureText)).toMatchObject({ kind: "refused" });
    expect(
      previewAnswerOutcome(
        {
          ok: false,
          failure: {
            kind: "diagnostic",
            diagnostic: { code: "KST_PREVIEW_ANSWER_NOT_RECORDED", message: "replaced" },
          },
        } as never,
        failureText,
      ),
    ).toEqual({ kind: "refused", message: failureText() });
  });

  it("goes only once the host's gate lets it; a reason is the refusal's line and nothing is sent", async () => {
    const failureText = () => "unused";
    const sent: string[] = [];
    const send = async () => {
      sent.push("answer_preview");
      return ok({ status: "taken" });
    };
    const reason = "Not sent: the page is switching revisions.";
    expect(await sendPreviewAnswer(async () => reason, send, failureText)).toEqual({
      kind: "refused",
      message: reason,
    });
    expect(sent).toEqual([]);
    expect(await sendPreviewAnswer(async () => null, send, failureText)).toEqual({ kind: "taken" });
    expect(await sendPreviewAnswer(undefined, send, failureText)).toEqual({ kind: "taken" });
    expect(sent).toEqual(["answer_preview", "answer_preview"]);
  });
});
