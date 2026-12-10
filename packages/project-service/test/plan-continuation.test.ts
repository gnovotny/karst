import { describe, expect, it } from "vitest";

import type { PlanDetailsV1, PlanTaskStatusV1 } from "@karst/authoring-surface/plan-tool";
import { HELM_CONTINUATION_LIMIT as CHAIN_LIMIT } from "@karst/chat/protocol";

import { REPLAY_STOPPED_TEXT } from "@karst/chat/replay";
import { initialHelmState, type HelmMessage } from "@karst/chat/state";

import { ContinuationChain, answerStance, readContinuationTurn } from "../src/plan-continuation.js";

const plan = (...statuses: PlanTaskStatusV1[]): PlanDetailsV1 => ({
  revision: 2,
  title: "Orders",
  tasks: statuses.map((status, index) => ({
    id: String(index),
    text: `Task ${String(index + 1)}`,
    status,
  })),
});

/** A report longer than the announcement cap. */
const REPORT =
  "The orders table, its filter row and the empty state are in place and checked. ".repeat(8);

describe("an answer that waits for the person", () => {
  it.each([
    ["an open question", "What should the empty state say?"],
    ["a named action", "The list renders. Do you want me to publish it?"],
    ["a named action after a go-on verb", "Should I keep going with the database migration?"],
    ["a pronoun for the object", "Shall I continue with that?"],
    ["sign-off for a proposal", "Go ahead?"],
    ["sign-off for a named step", "Proceed with the rename?"],
    ["a choice", "Want me to keep going, or stop here?"],
    ["a question before a closing remark", "Keep going? It’s the last section."],
    ["a hold", "I'll pause here."],
    ["a hold with a typographic apostrophe", "I’m holding off until you pick a colour."],
    ["waiting on an answer", "Waiting on your answer about the schema."],
    ["needed sign-off", "That needs your sign-off before I touch the billing table."],
    ["a hand-over", "Over to you."],
    ["a Markdown-wrapped question", "**Which layout do you prefer?**"],
    ["the rest of a named action", "Should I continue with the rest of the deploy?"],
    [
      "the rest of a named two-word action",
      "Shall I continue with the rest of the production migration?",
    ],
    ["the remaining named actions", "Want me to continue with the remaining database drops?"],
    ["the remaining named actions, short", "Should I continue with the remaining prod deploys?"],
    ["the rest of a named object", "Would you like me to continue with the rest of the form?"],
    ["a go-on question after a colon", "Next is the production deploy: continue?"],
    ["a go-on question after a spaced hyphen", "Deploy is staged - continue?"],
    ["a go-on question after a dash", "Deploy is staged — continue?"],
    ["a go-on question after a semicolon", "The migration is ready; continue?"],
  ])("%s: %s", (_label, answer) => {
    expect(answerStance(answer)).toBe("waits");
  });

  it.each([
    ["a plain go-on question", "Keep going?"],
    [
      "an offer for the remaining work",
      "The header is wired up. Should I carry on with the remaining pages?",
    ],
    ["a statement", "The chart renders."],
    ["an announcement", "I’ll wire the save button next."],
    ["an earlier line's question", "Which colour? I picked teal.\n\nThe theme is saved."],
  ])("not %s: %s", (_label, answer) => {
    expect(answerStance(answer)).not.toBe("waits");
  });
});

describe("an answer that leaves its next step", () => {
  it.each([
    ["a bare go-on question", "Continue?"],
    ["a plain go-on question", "Should I keep going?"],
    ["permission for the next step", "May I carry on with the next step?"],
    ["permission phrased as okay", "Is it okay if I continue?"],
    ["an offer for the rest", "Would you like me to continue with the rest of the pages?"],
    ["the rest of it", "Shall I continue with the rest of it?"],
    ["the rest of them", "Should I carry on with the rest of them?"],
    ["moving on to the next step", "Should I move on to the next step?"],
    ["a counted generic unit", "Want me to continue with the remaining 3 files?"],
    ["an offer", "Want me to keep going?"],
    [
      "generic remaining work",
      "Two of five pages are restyled. Shall I go on with the remaining three?",
    ],
    ["a numbered step", "Continue with step 4?"],
    ["a Markdown-wrapped go-on question", "**Shall I keep going?**"],
    ["a typographic apostrophe", "Next, I’ll wire the save button to the orders table."],
    ["an announcement after a statement", "The table exists now. Let me add the filter row."],
    ["openers and going-to", "Okay, now I'm going to rename the route file."],
    ["a need", "First I need to fix the import in app.tsx."],
    ["a search", "Let me find where the router is defined."],
    ["work under way", "I'm restyling the sidebar now."],
    ["work under way, closing open", "Typechecking the project…"],
    ["work under way, three dots", "Running the seed script..."],
    [
      "file names inside the sentence",
      "Moved the helper into utils.ts. I'll update the imports in routes.tsx.",
    ],
    ["a version and a dash", "Bumped zod to 3.23.8 — let me rerun the build."],
    ["a semicolon", "Schema saved; I'll generate the form next."],
    ["a Markdown-wrapped announcement", "**Let me check the orders page.**"],
    ["a quoted announcement", "> I'll review the diff."],
    ["a list item", "- Next I will add the empty state."],
    ["code marks", "`Running lint`…"],
    ["a closing remark", "I'll verify the totals. Nothing needed from you."],
    ["a go-on question at any length", `${REPORT}\n\nShall I keep going?`],
  ])("%s: %s", (_label, answer) => {
    expect(answerStance(answer)).toBe("next-step");
  });

  it.each([
    ["a named action", "Should I keep going with the deploy?"],
    ["sign-off for a proposal", "Proceed?"],
    ["an outward action", "I'll publish it now."],
    ["a destructive action", "I'll remove the old table."],
    ["a step that waits on the person", "I'll fix the header once you confirm the copy."],
    ["a request for feedback", "Let me know if the colours look right."],
    ["the person as the object", "I'll update you when the import finishes."],
    ["trouble, not work", "I'm running low on context, so I'll stop here."],
    ["a later time", "I'll look at the chart styles tomorrow."],
    ["a remark", "I'll try my best."],
    ["a finished result", "Checking the logs showed nothing."],
    ["a report", "The orders page lists, filters and sorts orders."],
    ["an announcement closing a long answer", `${REPORT}\n\nI'll run the type check.`],
    ["an empty answer", ""],
  ])("not %s: %s", (_label, answer) => {
    expect(answerStance(answer)).not.toBe("next-step");
  });
});

describe("an answer that says the request is unfinished", () => {
  // The closing answers of luna run 20261127T181832856Z-08d49a, which started no continuation.
  it.each([
    [
      "default.plant-stock.1",
      "I started the change, but the edit was refused because the old pot-size field appears in both the add and edit forms. The list still uses the original text size, so the requested change isn’t complete.",
    ],
    [
      "default.tool-library.1",
      "The loan is recorded, but the home page’s tool cards don’t currently read loan records. The action I tried to add for preventing repeat loans also wasn’t compatible with the tool list’s fields, so I haven’t changed the app yet.\n\nI’ll need to connect the tool display and lending flow to the loans collection so it can show the due date and refuse a second active loan.",
    ],
    [
      "ask-first.tool-library.1",
      "I added loan data to the home page’s tool query, but it still isn’t rendering loan status. I haven’t yet added the “On loan until” display or blocked duplicate loans, so the requested fix is incomplete.",
    ],
    [
      "templates-first.recipe-box.1",
      "I couldn’t add **Recipe count** yet: the current data model has recipe-ingredient entries linked to recipes, but no separate ingredient relationship for those entries. The ingredient detail page therefore can’t reliably count recipes using an ingredient. The model needs that relationship before this count can be added.",
    ],
    [
      "ask-first.recipe-box.1",
      "I couldn’t add **Recipe count** yet. The ingredient page’s aggregate slot only counts records in a collection that links to the ingredient, but the current schema links ingredients to recipes—not recipes to ingredients. I tried the slot using both collections, and both were refused.\n\nThe next step is to change the relationship structure so a recipe can link to its ingredients, then add the count to the ingredient page.",
    ],
    [
      "ask-first.volunteer-rota.1",
      "The volunteer-management page and volunteer/shift records are scaffolded. I couldn’t complete the rota: the home-page edit was refused because it imported a `volunteers` export that the generated module doesn’t provide. Priya’s record and her shift also haven’t been added, and the home page doesn’t yet list upcoming shifts.\n\nNext, I need to inspect the generated volunteer module, repair the home page, and add the starting records. Priya’s phone number will be left blank, as selected.",
    ],
    ["giving up", "I gave up on the drag-and-drop ordering after three refused writes."],
    [
      "before a short named step",
      "I couldn’t add the count yet. Let me restructure the relationship.",
    ],
    ["work not done", "The rename is done, but the import work isn't finished yet."],
    // ask-first.volunteer-rota.1 (luna run 20261127T202104610Z-6cf4c5, frame 3290): a requested
    // thing named by its own noun.
    [
      "a requested thing by its own noun",
      "The **/print** page and “Rota for the week” heading are in place, but the weekly shift list is not loading: its query still triggers an error boundary after a repair attempt. The requested listing remains incomplete.",
    ],
    ["a requested thing not complete", "The requested export isn't complete yet."],
  ])("%s", (_label, answer) => {
    expect(answerStance(answer)).toBe("unfinished");
  });

  it.each([
    [
      "a done report",
      "The orders page lists, filters and sorts orders. The request is complete.",
      "done",
    ],
    ["nothing found", "I couldn’t find any broken links, so nothing needed changing.", "done"],
    [
      "a change left alone on purpose",
      "I added the filter row. I haven’t changed the schema.",
      "done",
    ],
    [
      "an optional idea after done work",
      "The orders page lists and filters orders. I haven’t added CSV export yet; I can add it if you want.",
      "done",
    ],
    [
      "incomplete data, not work",
      "The import finished; the source data is incomplete for two rows.",
      "done",
    ],
    [
      "incomplete requested data, not work",
      "The import finished; the requested data is incomplete for two rows.",
      "done",
    ],
    [
      "a way around it",
      "I couldn’t add the count through the aggregate slot, so I wrote the query by hand.",
      "done",
    ],
    ["a replacement", "I gave up on drag-and-drop and used up/down buttons instead.", "done"],
    [
      "a stated limit",
      "The form saves notes. I can’t change existing rows from code; edit them in the Data tab.",
      "done",
    ],
    [
      "no records yet",
      "The roster page is live. I haven’t added any volunteers yet, so it shows its empty state.",
      "done",
    ],
    [
      "an offer in the next sentence",
      "The ingredient page lists recipes. I couldn’t add the count. If you want, I can restructure the relationship.",
      "done",
    ],
    [
      "a question to the person",
      "I couldn’t add the chart yet. Which chart library do you want?",
      "waits",
    ],
    [
      "done work and a named next step",
      "The list page is done. Let me add the empty state.",
      "next-step",
    ],
    [
      "an offer to go on",
      "I haven’t finished the remaining pages yet. Want me to keep going?",
      "next-step",
    ],
  ])("not %s: %s", (_label, answer, stance) => {
    expect(answerStance(answer)).toBe(stance);
  });
});

describe("a run a replay's stop ended", () => {
  const run = (text: string, provider = "karst-replay") =>
    readContinuationTurn({
      ...initialHelmState,
      since: 0,
      messages: [
        {
          role: "user",
          key: "m0",
          timestamp: 0,
          parts: [{ kind: "text", key: "m0:0", text: "Build it.", final: true }],
        },
        {
          role: "assistant",
          key: "m1",
          timestamp: 1,
          provider,
          model: "replay",
          stopReason: "stop",
          parts: [{ kind: "text", key: "m1:0", text, final: true }],
        },
      ] satisfies HelmMessage[],
    });

  it("is not continued: the stop line answers every later request too", () => {
    expect(run(REPLAY_STOPPED_TEXT).blocked).toBe(true);
    // A stop mid-stream: the stop line follows what the message already said.
    expect(run(`Adding the board.\n\n${REPLAY_STOPPED_TEXT}`).blocked).toBe(true);
    expect(run("Built the board.").blocked).toBe(false);
    // Another model's answer that ends with the same text is no replay's stop.
    expect(run(REPLAY_STOPPED_TEXT, "openrouter").blocked).toBe(false);
  });
});

describe("ContinuationChain", () => {
  describe("unfinished", () => {
    const unfinishedTurn = {
      plan: null,
      earlierPlan: null,
      answer: "I couldn’t add **Recipe count** yet: the schema has no ingredient relationship.",
    };

    it("continues an answer that says the request is unfinished, with a note naming that", () => {
      const chain = new ContinuationChain();
      expect(chain.decide({ chained: false, saved: false, ...unfinishedTurn })).toEqual({
        kind: "unfinished",
        count: 1,
        limit: 2,
        total: 1,
      });
      expect(chain.note()).toContain("Your last answer said part of the request is not done yet.");
      expect(chain.note()).toMatch(/\(Continuation 1 of 2\.\)$/u);
    });

    it("takes a second one only after a continuation that saved, and at most two", () => {
      const chain = new ContinuationChain();
      chain.decide({ chained: false, saved: false, ...unfinishedTurn });
      expect(chain.decide({ chained: true, saved: true, ...unfinishedTurn })).toEqual({
        kind: "unfinished",
        count: 2,
        limit: 2,
        total: 2,
      });
      expect(chain.decide({ chained: true, saved: true, ...unfinishedTurn })).toBeNull();

      const stuck = new ContinuationChain();
      stuck.decide({ chained: false, saved: false, ...unfinishedTurn });
      // The continuation saved nothing and still reports the work unfinished: no progress.
      expect(stuck.decide({ chained: true, saved: false, ...unfinishedTurn })).toBeNull();
    });

    it("counts toward the request's limit with the other kinds", () => {
      const chain = new ContinuationChain();
      const announce = { plan: null, earlierPlan: null, answer: "Let me add the filter row." };
      chain.decide({ chained: false, saved: false, ...announce });
      chain.decide({ chained: true, saved: false, ...announce });
      expect(chain.decide({ chained: true, saved: true, ...unfinishedTurn })).toEqual({
        kind: "unfinished",
        count: 1,
        limit: 1,
        total: 3,
      });
      expect(chain.decide({ chained: true, saved: true, ...unfinishedTurn })).toBeNull();
    });

    it("ends the chain after an unfinished continuation that saved nothing, whatever follows", () => {
      const chain = new ContinuationChain();
      chain.decide({ chained: false, saved: false, ...unfinishedTurn });
      const askToGoOn = { plan: null, earlierPlan: null, answer: "Want me to keep going?" };
      expect(chain.decide({ chained: true, saved: false, ...askToGoOn })).toBeNull();
      const open = { plan: plan("pending"), earlierPlan: null, answer: "x" };
      chain.decide({ chained: false, saved: false, ...unfinishedTurn });
      expect(chain.decide({ chained: true, saved: false, ...open })).toBeNull();
    });

    it("leaves open plan tasks to a plan continuation", () => {
      const chain = new ContinuationChain();
      expect(
        chain.decide({ chained: false, saved: false, ...unfinishedTurn, plan: plan("pending") }),
      ).toMatchObject({ kind: "plan" });
    });
  });

  it("continues open tasks until the plan is done", () => {
    const chain = new ContinuationChain();
    expect(
      chain.decide({
        chained: false,
        saved: false,
        plan: plan("in_progress", "pending"),
        earlierPlan: null,
        answer: "x",
      }),
    ).toEqual({ kind: "plan", count: 1, limit: 3, total: 1 });
    expect(chain.note()).toContain("- [in progress] Task 1\n- [pending] Task 2\n");
    expect(chain.note()).toMatch(/\(Continuation 1 of 3\.\)$/u);
    expect(
      chain.decide({
        chained: true,
        saved: false,
        plan: plan("completed", "completed"),
        earlierPlan: null,
        answer: "Done.",
      }),
    ).toBeNull();
  });

  it("stops when a continuation made no progress: the same open tasks, by text and status", () => {
    const chain = new ContinuationChain();
    const open = plan("completed", "in_progress");
    expect(
      chain.decide({ chained: false, saved: false, plan: open, earlierPlan: null, answer: "x" }),
    ).not.toBe(null);
    // The continuation sent no plan update: the chain's plan stands, unchanged.
    expect(
      chain.decide({ chained: true, saved: false, plan: null, earlierPlan: null, answer: "x" }),
    ).toBeNull();
  });

  it("does not count reordered open tasks as progress", () => {
    const chain = new ContinuationChain();
    const first = plan("in_progress", "pending");
    const reordered: PlanDetailsV1 = { ...first, tasks: [...first.tasks].reverse() };
    expect(
      chain.decide({ chained: false, saved: false, plan: first, earlierPlan: null, answer: "x" }),
    ).not.toBe(null);
    expect(
      chain.decide({
        chained: true,
        saved: false,
        plan: reordered,
        earlierPlan: null,
        answer: "x",
      }),
    ).toBeNull();
  });

  it("counts a continuation that saved as progress, though its open tasks are unchanged", () => {
    const chain = new ContinuationChain();
    const open = plan("completed", "in_progress", "pending");
    const turn = { plan: open, earlierPlan: null, answer: "x" };
    expect(chain.decide({ chained: false, saved: false, ...turn })).toMatchObject({ count: 1 });
    // The continuation saved and restated the same plan: progress.
    expect(chain.decide({ chained: true, saved: true, ...turn })).toEqual({
      kind: "plan",
      count: 2,
      limit: 3,
      total: 2,
    });
    // It saved and sent no plan update: progress too.
    expect(chain.decide({ chained: true, saved: true, ...turn, plan: null })).toMatchObject({
      count: 3,
    });
  });

  it("stops after a continuation that saved, once a later one neither saves nor changes the tasks", () => {
    const chain = new ContinuationChain();
    const turn = { plan: plan("in_progress", "pending"), earlierPlan: null, answer: "x" };
    chain.decide({ chained: false, saved: false, ...turn });
    expect(chain.decide({ chained: true, saved: true, ...turn })).not.toBeNull();
    expect(chain.decide({ chained: true, saved: false, ...turn })).toBeNull();
  });

  it(`stops at ${String(CHAIN_LIMIT)} continuations however many saves they make`, () => {
    const chain = new ContinuationChain();
    const turn = { plan: plan("in_progress", "pending"), earlierPlan: null, answer: "x" };
    const counts = [false, true, true, true].map(
      (chained) => chain.decide({ chained, saved: true, ...turn })?.count ?? null,
    );
    expect(counts).toEqual([1, 2, 3, null]);
  });

  it(`stops at ${String(CHAIN_LIMIT)} continuations however much progress each makes`, () => {
    const chain = new ContinuationChain();
    const tasks: PlanTaskStatusV1[][] = [
      ["in_progress", "pending", "pending", "pending", "pending"],
      ["completed", "in_progress", "pending", "pending", "pending"],
      ["completed", "completed", "in_progress", "pending", "pending"],
      ["completed", "completed", "completed", "in_progress", "pending"],
    ];
    const counts = tasks.map(
      (statuses, index) =>
        chain.decide({
          chained: index > 0,
          saved: false,
          plan: plan(...statuses),
          earlierPlan: null,
          answer: "x",
        })?.count ?? null,
    );
    expect(counts).toEqual([1, 2, 3, null]);
  });

  it("takes at most two next-step continuations, and shows the limit it can still reach", () => {
    const chain = new ContinuationChain();
    const announce = {
      plan: null,
      earlierPlan: null,
      answer: "Let me wire the filter to the query.",
    };
    expect(chain.decide({ chained: false, saved: false, ...announce })).toEqual({
      kind: "next-step",
      count: 1,
      limit: 2,
      total: 1,
    });
    expect(chain.note()).toContain("it announced that step, or asked whether to continue");
    expect(chain.decide({ chained: true, saved: false, ...announce })).toEqual({
      kind: "next-step",
      count: 2,
      limit: 2,
      total: 2,
    });
    expect(chain.decide({ chained: true, saved: false, ...announce })).toBeNull();
  });

  it("lets a plan continuation follow next-step ones within the one limit", () => {
    const chain = new ContinuationChain();
    const ask = { plan: null, earlierPlan: null, answer: "Want me to keep going?" };
    chain.decide({ chained: false, saved: false, ...ask });
    chain.decide({ chained: true, saved: false, ...ask });
    expect(
      chain.decide({
        chained: true,
        saved: false,
        plan: plan("in_progress"),
        earlierPlan: null,
        answer: "x",
      }),
    ).toEqual({ kind: "plan", count: 3, limit: 3, total: 3 });
    expect(
      chain.decide({
        chained: true,
        saved: false,
        plan: plan("completed", "in_progress"),
        earlierPlan: null,
        answer: "x",
      }),
    ).toBeNull();
  });

  it("never continues the tasks left open from before the request", () => {
    const chain = new ContinuationChain();
    const earlier = plan("in_progress", "pending");
    expect(
      chain.decide({
        chained: false,
        saved: false,
        plan: earlier,
        earlierPlan: earlier,
        answer: "x",
      }),
    ).toBeNull();
    // A task the request moved on counts: task 1 completed, task 2 still as it was.
    expect(
      chain.decide({
        chained: false,
        saved: false,
        plan: {
          revision: 2,
          title: "Orders",
          tasks: [...plan("completed", "pending").tasks, plan("pending").tasks[0]!],
        },
        earlierPlan: earlier,
        answer: "x",
      }),
    ).toMatchObject({ kind: "plan" });
  });

  describe("home-page", () => {
    const NOTICE = "Saved. / still shows the starter's empty page (src/routes/index.tsx).";
    const done = { plan: plan("completed"), earlierPlan: null, answer: REPORT };

    it("continues once when the run left / as the starter page, quoting the save's note", () => {
      const chain = new ContinuationChain();
      expect(chain.decide({ chained: false, saved: true, home: NOTICE, ...done })).toEqual({
        kind: "home-page",
        count: 1,
        limit: 3,
        total: 1,
      });
      expect(chain.note()).toContain(`\n${NOTICE}\n`);
      expect(chain.note()).toMatch(/\(Continuation 1 of 3\.\)$/u);
      // The continuation left / as it was: at most one per request.
      expect(chain.decide({ chained: true, saved: true, home: NOTICE, ...done })).toBeNull();
    });

    it("does not continue when / changed after the note, or no save named /", () => {
      for (const home of [null, undefined]) {
        const chain = new ContinuationChain();
        expect(chain.decide({ chained: false, saved: true, home, ...done })).toBeNull();
      }
    });

    it("goes before the plan's open tasks, which continue after it", () => {
      const chain = new ContinuationChain();
      const open = { plan: plan("completed", "pending"), earlierPlan: null, answer: "x" };
      expect(chain.decide({ chained: false, saved: true, home: NOTICE, ...open })).toMatchObject({
        kind: "home-page",
      });
      // The open task gets its plan continuation though the home-page one saved nothing.
      expect(chain.decide({ chained: true, saved: false, ...open })).toEqual({
        kind: "plan",
        count: 2,
        limit: 3,
        total: 2,
      });
      expect(chain.decide({ chained: true, saved: false, ...open })).toBeNull();
    });

    it("follows a plan continuation whose save left the note, and counts against the limit", () => {
      const chain = new ContinuationChain();
      const open = (...statuses: PlanTaskStatusV1[]) => ({
        plan: plan(...statuses),
        earlierPlan: null,
        answer: "x",
      });
      expect(
        chain.decide({
          chained: false,
          saved: false,
          ...open("in_progress", "pending", "pending"),
        }),
      ).toMatchObject({ kind: "plan", count: 1 });
      expect(
        chain.decide({
          chained: true,
          saved: true,
          home: NOTICE,
          ...open("completed", "in_progress", "pending"),
        }),
      ).toEqual({ kind: "home-page", count: 2, limit: 3, total: 2 });
      // A second note in the same request continues no more for /.
      expect(
        chain.decide({
          chained: true,
          saved: true,
          home: NOTICE,
          ...open("completed", "completed", "in_progress"),
        }),
      ).toMatchObject({ kind: "plan", count: 3 });
      expect(chain.decide({ chained: true, saved: false, home: NOTICE, ...done })).toBeNull();
    });
  });

  describe("stopped-call", () => {
    const STOP =
      "KST_TOOL_ARGUMENT_WHITESPACE_STALL: source_edit argument generation stopped after excessive JSON whitespace; this call was not submitted. Send it again as a new complete call.";
    const cut = { plan: null, earlierPlan: null, answer: undefined, stopped: STOP };

    it("continues once after a guard stopped a call, quoting the guard's message", () => {
      const chain = new ContinuationChain();
      expect(chain.decide({ chained: false, saved: false, ...cut })).toEqual({
        kind: "stopped-call",
        count: 1,
        limit: 3,
        total: 1,
      });
      expect(chain.note()).toBe(
        [
          "Automatic continuation; the person did not write this message. Karst stopped your last tool call before it ran:",
          STOP,
          "Do not ask the person whether to continue. Nothing here approves a risky or destructive action. If you must wait, need the person's input or approval, or cannot get further, say so in one short line and end your turn.",
          "(Continuation 1 of 3.)",
        ].join("\n"),
      );
      // A second stop in the same request ends the chain.
      expect(chain.decide({ chained: true, saved: false, ...cut })).toBeNull();
    });

    it("goes first, even after a continuation that made no progress, and counts toward the limit", () => {
      const chain = new ContinuationChain();
      const unfinishedTurn = {
        plan: null,
        earlierPlan: null,
        answer: "I couldn't add the filter.",
      };
      const open = { plan: plan("in_progress", "pending"), earlierPlan: null, answer: "x" };
      chain.decide({ chained: false, saved: false, ...unfinishedTurn });
      expect(
        chain.decide({ chained: true, saved: false, home: "note", ...open, stopped: STOP }),
      ).toEqual({ kind: "stopped-call", count: 2, limit: 3, total: 2 });
      // The open tasks continue after it.
      expect(chain.decide({ chained: true, saved: false, ...open })).toMatchObject({
        kind: "plan",
        total: 3,
      });
      expect(chain.decide({ chained: true, saved: true, ...open })).toBeNull();

      const full = new ContinuationChain();
      const announce = { plan: null, earlierPlan: null, answer: "Let me add the filter row." };
      full.decide({ chained: false, saved: false, ...announce });
      full.decide({ chained: true, saved: false, ...announce });
      full.decide({ chained: true, saved: true, ...unfinishedTurn });
      expect(full.decide({ chained: true, saved: true, ...cut })).toBeNull();
    });
  });

  it("starts a new chain for a turn that was not a continuation", () => {
    const chain = new ContinuationChain();
    const open = { plan: plan("in_progress"), earlierPlan: null, answer: "x" };
    chain.decide({ chained: false, saved: false, ...open });
    chain.decide({
      chained: true,
      saved: false,
      plan: plan("completed", "in_progress"),
      earlierPlan: null,
      answer: "x",
    });
    expect(chain.decide({ chained: false, saved: false, ...open })).toMatchObject({ count: 1 });
    chain.end();
    expect(() => chain.note()).toThrow(TypeError);
  });
});
