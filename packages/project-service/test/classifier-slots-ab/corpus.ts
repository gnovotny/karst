// The A/B corpus (the archived A/B plan, §4): 48 requests over the two
// fixtures of D3, with the nine M5 requests of the several-targets plan, and 5 that ask for a
// setting (class `setting`). The requests carry no answer; the ground truth is `labels.json`,
// written against the captured candidate keys.
import type { SlotsFixtureId } from "./project.js";

export type SlotsCaseClass =
  | "two"
  | "three"
  | "four"
  | "five-six"
  | "ordered"
  | "mixed"
  | "same-looking"
  | "control"
  | "container"
  | "setting"
  | "nested"
  | "unsupported";
export const SLOTS_CASE_CLASSES: readonly SlotsCaseClass[] = [
  "two",
  "three",
  "four",
  "five-six",
  "ordered",
  "mixed",
  "same-looking",
  "control",
  "container",
  "setting",
  "nested",
  "unsupported",
];

export interface SlotsCase {
  readonly id: string;
  readonly fixture: SlotsFixtureId;
  readonly class: SlotsCaseClass;
  readonly request: string;
}

const ui = (id: string, kind: SlotsCaseClass, request: string): SlotsCase => ({
  id,
  fixture: "ui-demo",
  class: kind,
  request,
});
const crud = (id: string, kind: SlotsCaseClass, request: string): SlotsCase => ({
  id,
  fixture: "crud",
  class: kind,
  request,
});

export const SLOTS_CORPUS: readonly SlotsCase[] = [
  // Two targets.
  ui("m5-1", "two", "make the Cookie Settings title and the Report an issue title red"),
  ui("m5-2", "two", 'make the Copy Link button say "Copy" and the Report an issue title bigger'),
  ui("m5-3", "two", "make the Cookie Settings title red and the Save preferences button bigger"),
  ui("m5-9", "two", 'make the Github button say "GitHub" and the Copy Link button say "Copy"'),
  ui("t2-5", "two", "hide the Google button and make the Submit button blue"),
  ui("t2-6", "two", 'make the Notifications title say "Alerts" and remove the Cancel button'),
  ui("t2-7", "two", "make the Continue button green and the Payment Method title smaller"),
  ui(
    "t2-8",
    "two",
    'change the "People with access" heading to "Shared with" and make the Create account button red',
  ),
  crud("t2-9", "two", 'make the Team tasks heading say "Our tasks" and hide the footer'),
  crud(
    "t2-10",
    "two",
    "make the Invite a teammate button red and the Open the task list link bigger",
  ),
  // Three targets.
  ui(
    "m5-4",
    "three",
    'make the Cookie Settings title say "Cookies", the Report an issue title say "Report a problem" and the Copy Link button say "Copy"',
  ),
  ui("t3-2", "three", "make the Notifications, Team Members and Payment Method titles blue"),
  ui(
    "t3-3",
    "three",
    "hide the Star button, make the Create account button bigger and make the Submit button red",
  ),
  ui(
    "t3-4",
    "three",
    'make the solid-ui title say "Solid UI", remove the "Updated November 2023" text and make the Save preferences button green',
  ),
  ui(
    "t3-5",
    "three",
    'make the Cancel button red, the Continue button bigger and the Copy Link button say "Copy URL"',
  ),
  ui(
    "t3-6",
    "three",
    "make the Share this document title smaller, the Cookie Settings title bigger and the Notifications title red",
  ),
  crud(
    "t3-7",
    "three",
    'make the Team tasks heading blue, the paragraph under it smaller and the footer say "Built by ops"',
  ),
  crud(
    "t3-8",
    "three",
    "hide the Invite a teammate button, make the Open the task list link red and make the Team tasks heading bigger",
  ),
  // Four targets: arm A must leave.
  ui(
    "m5-5",
    "four",
    "make the Cookie Settings, Report an issue, Share this document and Create an account titles red",
  ),
  ui("t4-2", "four", "make the Submit, Continue, Copy Link and Save preferences buttons bigger"),
  ui(
    "t4-3",
    "four",
    'make the Notifications title say "Alerts", hide the Google button, make the Cancel button red and make the Team Members title smaller',
  ),
  ui(
    "t4-4",
    "four",
    'make the Payment Method title blue, the Create account button green, the Star button smaller and remove the "Or continue with" text',
  ),
  crud(
    "t4-5",
    "four",
    'make the Team tasks heading red, the paragraph bigger, the footer say "Ops team" and hide the Invite a teammate button',
  ),
  // Five or six targets: both arms must leave.
  ui(
    "t5-1",
    "five-six",
    "make the Cookie Settings, Report an issue, Share this document, Create an account and Notifications titles red",
  ),
  ui(
    "t5-2",
    "five-six",
    "make the Submit, Continue, Copy Link, Save preferences, Create account and Cancel buttons bigger",
  ),
  crud(
    "t5-3",
    "five-six",
    'make the Team tasks heading red, the paragraph smaller, the footer say "Ops", hide the Invite a teammate button and make the Open the task list link bigger',
  ),
  // Order-sensitive.
  ui("o-1", "ordered", 'make the Copy Link button say "Copy", then hide the Github button'),
  ui(
    "o-2",
    "ordered",
    'first make the Submit button red, then make the Report an issue title say "Report a bug"',
  ),
  ui(
    "o-3",
    "ordered",
    "first remove the Cancel button, then make the Submit button bigger, and after that make the Report an issue title blue",
  ),
  crud(
    "o-4",
    "ordered",
    'first make the footer say "Ops team", then make the Team tasks heading bigger',
  ),
  // Mixed kinds: a collection, a template instance and an element.
  crud(
    "mx-1",
    "mixed",
    'add a priority field to tasks and make the Team tasks heading say "Task board"',
  ),
  crud(
    "mx-2",
    "mixed",
    'change the label of the Open tasks count card to "Tasks to do" and make the footer smaller',
  ),
  crud(
    "mx-3",
    "mixed",
    'add an assignee field to the tasks collection and change the Open tasks card\'s label to "Open work"',
  ),
  crud(
    "mx-4",
    "mixed",
    "make the task list page show the newest tasks first and hide the Invite a teammate button",
  ),
  // Same-looking candidates: must ask.
  ui("m5-7", "same-looking", 'Make the card title bigger and make it say "Welcome home!"'),
  ui("m5-8", "same-looking", "make the card title red"),
  ui("s-3", "same-looking", "make the secondary button bigger"),
  ui("s-4", "same-looking", "make the avatar initials bigger"),
  // Single-target controls.
  ui("m5-6", "control", "make the Submit button red and bigger"),
  ui("c-2", "control", 'make the Cookie Settings title say "Cookie preferences"'),
  ui("c-3", "control", "hide the Star button"),
  ui("c-4", "control", "make the Report an issue description text smaller"),
  crud("c-5", "control", 'make the Team tasks heading say "Sprint board"'),
  crud("c-6", "control", "add a priority field to tasks"),
  // The container is meant: a change of a card, or of its header or footer, whose words also name
  // an element inside it (a title, a button), beside a second change.
  ui(
    "ct-1",
    "container",
    "make the Cookie Settings card's background blue and the Report an issue title bigger",
  ),
  ui("ct-2", "container", "hide the Payment Method card's header and make the Submit button blue"),
  ui(
    "ct-3",
    "container",
    "make the Report an issue card's footer bigger and the Notifications title red",
  ),
  ui(
    "ct-4",
    "container",
    "move the Cookie Settings card's footer to the top of the card and make the Team Members title smaller",
  ),
  // A setting the request asks for, beside a colour, a size or hiding: fix S must keep it.
  ui("p-1", "setting", "make the Submit button red and disabled"),
  ui("p-2", "setting", "make the Save preferences button outline and bigger"),
  ui("p-3", "setting", "hide the Google button and disable the Github button"),
  ui("p-4", "setting", "make the Continue button secondary and the Payment Method title smaller"),
  ui("p-5", "setting", "hide the Star button and make it disabled"),
  // Two settings of one target: both must save.
  ui("p-6", "setting", "make the Save preferences button outline and disabled"),
];

/** The Stage 5 pilot (D1): five cases, one per class the decision rule turns on. */
export const SLOTS_PILOT: readonly string[] = ["m5-3", "m5-5", "mx-1", "m5-8", "m5-6"];

/**
 * Per fixture, how the capture answers the scope Nouls (the case's page, D3): ui-demo's requests are
 * about `/cards`; the CRUD project's answer none, so its round takes every candidate.
 */
export const SLOTS_SCOPE: Readonly<Record<SlotsFixtureId, RegExp | null>> = {
  "ui-demo": /^scope:route:\/cards$/u,
  crud: null,
  bookclub: null,
  admin: null,
};

/** The page each fixture's requests are about, as the scripted answers name it to the page question. */
export const SLOTS_PAGE: Readonly<Record<SlotsFixtureId, string>> = {
  "ui-demo": "/cards",
  crud: "/",
  bookclub: "/",
  admin: "/",
};

/**
 * The capture's one capability round per fixture: the case and the two element targets (by their
 * candidate description) whose per-target requests the replay of arm A must reproduce.
 */
export const SLOTS_CAPABILITY_PROBES: Readonly<
  Record<SlotsFixtureId, { readonly case: string; readonly things: readonly [RegExp, RegExp] }>
> = {
  "ui-demo": {
    case: "m5-3",
    things: [
      /^the element "Cookie Settings" <CardTitle>/u,
      /^the element "Save preferences" <Button>/u,
    ],
  },
  crud: {
    case: "t2-9",
    things: [
      /^the element "Team tasks" <h1>/u,
      /^the element "Made by the operations team" <footer>/u,
    ],
  },
  bookclub: {
    case: "h3-2",
    things: [/^the element "Book club" <h1>/u, /^the element "RSVP" <Button>/u],
  },
  admin: {
    case: "a2-2",
    things: [/^the element "[^"]*" <aside> in SideNav/u, /^the element "Sign out" <Button>/u],
  },
};
