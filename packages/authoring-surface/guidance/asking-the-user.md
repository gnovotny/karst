# asking-the-user — typed answers with await_program

`ask_questions` and `await_program` show a question and hold the call until the person answers;
the same turn continues with the result. Every conversation Karst runs has both (Studio chats,
application chats and program chats); terminal attachments have neither. In a program chat, a
generation run asks only when its message says so; any other run's call refuses KST_QUESTION_REQUEST_INVALID with
reason `non-interactive`.

Ask only what passes all three tests: a user would notice the answer, one click can answer it, and
only the owner can decide it. When you can act on a sensible default, act and state the default in
your final message. Leave out implementation details, operational facts the result can omit for now,
and anything the request already decides.

Write each choice as a direction of 2 to 6 words, genuinely different from the others, specific to
this request rather than a generic word such as "Modern". Choices are directions, never invented
facts.

Add a `why` of one short sentence on what the answer changes, such as "This becomes your headline."
Give each option a `description` of one sentence that lets the owner see or hear the result. Set
`allow_multiple` only when choices can coexist, such as content areas; never for the feel or the
main action.

1. **Simple choices: `ask_questions`**, with no program. Up to 5 questions, each with an optional
   `why` and up to 5 `options` (`label`, optional `description`, at most one `recommended`), for
   example `{ questions: [{ question: "Which direction?", options: [{ label: "Warm editorial",
   recommended: true }, { label: "Quiet minimal" }] }] }`. `{ allow_multiple: true }` takes
   several options; the person may type their own words unless `{ allow_custom: false }`, and a
   question without options takes only their words. It returns
   `{ status: "answered", answers: [{ question, selected, custom }] }`, where `selected` lists
   option labels, or `{ status: "skipped" }` when the person chooses "Use your defaults": act on
   your defaults and state them. It shows in chat only and has no Cancel.
2. **A typed answer: `await_program` with `template`.** One call creates an ephemeral `Form` or
   `Wizard` from `result` and asks, for example
   `{ template: "Form", result: "{ reason: string; amount: number }",
   fills: { multiline: { kind: "literal", value: ["reason"] } }, placement: "dialog" }`.
   `fills` takes only the optional slots (`labels`, `multiline`, `dateTime`, and `Wizard`'s
   `steps`); a supplied `result` or `definition` refuses KST_QUESTION_REQUEST_INVALID `fills`, and `props` refuses.
   A fill or create refusal returns `{ status: "refused", diagnostics }` and shows nothing.
3. **A custom form: `await_program` with `programId`.** Author a program whose default client
   component takes `submit` and `cancel`, then call `await_program` with its `programId` and the
   answer type as `result` (the **same** string a `Form` or `Wizard` fill in it used), for example
   `{ programId: "refund-form", result: "{ reason: string; amount: number }",
   props: { title: "Refund details" }, placement: "dialog" }`.
   Supply inputs in `props`; the host supplies `submit` and `cancel`. Never override them. Use an
   ephemeral program for a one-off question; a reusable durable form is also supported.
   The form awaits `props.submit(value)`. A rejected value returns
   `{ ok: false, issues: [{ path, expected }] }`; show those issues and keep the form open.
   Always include a visible Cancel control calling `props.cancel()`. The host adds no Cancel
   button and no timeout.

`await_program` returns `{ status: "answered", value }` for a valid answer and
`{ status: "cancelled", reason }` for a Cancel. When the person types a message instead of
answering an open chat-placement question, either tool returns `{ status: "replied", text }`: the
text, with any page context and picked elements, is their answer and does not arrive again as a
message. Dialog, workspace and named-mount questions keep waiting while the person types. A
conversation shows one chat question at a time; a second, from either tool, refuses KST_QUESTION_REQUEST_INVALID
`question-open`.

`result` supports primitives, literals, arrays, tuples, object members, unions and `Date` within
the transportable type subset. Use an inline type or a project-root import type such as
`import("src/refund").RefundAnswer`. The host reads the exported alias or interface and its
references from the current project head without executing modules. Package types, cycles,
unsupported shapes and bare names other than `Date` refuse with KST_RESULT_TYPE_UNSUPPORTED. The contract is frozen
when the question opens; later type edits do not change the pending answer contract. Template
fills use the same resolver. Generated forms have a smaller field subset: unsupported controls
refuse KST_FORM_FIELD_UNSUPPORTED rather than silently changing the answer type.

`Form` and `Wizard` accept `multiline` and `dateTime` lists beside `labels`, using the same answer
field paths. `multiline: ["note"]` renders a string textarea; `dateTime: ["start"]` requires a Date
field and adds a local-time input. Invalid paths refuse KST_FORM_FIELD_PATH_INCOMPATIBLE. Empty nullable string, number and
Date fields submit null. Arrays of literal choices render checkbox groups and submit checked
values in option order. With `dateTime`, both day and time are required to construct the local
browser instant; a day without a time is invalid even on optional or nullable fields. Date-only
fields retain midnight UTC values.

Placement defaults to `"chat"`, inside the tool card. `"dialog"` opens a modal and `"workspace"`
shows a persistent Studio tile. `"workspace"` is available only while the chat turn's latest message,
steering and follow-up messages included, was sent from Studio; after a message the application
sent, whose page has no Studio workspace, and in a generation run it refuses KST_QUESTION_REQUEST_INVALID with reason
`placement`. For an application mount, use `placement: { name: "checkout" }`,
choosing a literal name from `read_programs`' `mounts`. Every mount with that name shows its
own form instance. Answering in any tab closes all copies and restores the current bound program
or fallback without rebinding the name. If no mount is open, the tool card reports that waiting
location and the question stays open. One question can occupy a name project-wide; a second
refuses KST_QUESTION_PLACEMENT_OCCUPIED without replacing it.

Reloading, closing a tab and switching conversations do not cancel a question. A valid submission,
Cancel, a typed reply, turn abort, program end or form failure resolves it once. An ephemeral form ends after its
last open question; a durable form remains. A service restart interrupts the turn without producing
a question result. Repair a coded form failure before opening a fresh question.
