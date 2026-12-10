// The held-out set: 20 requests over the book club fixture, an app no reading rule was tuned on.
// Its facts and labels sit beside this file (`facts.json`, `labels.json`), captured and labelled
// as the main corpus is.
import type { SlotsCase, SlotsCaseClass } from "../corpus.js";

const book = (id: string, kind: SlotsCaseClass, request: string): SlotsCase => ({
  id,
  fixture: "bookclub",
  class: kind,
  request,
});

export const SLOTS_HELDOUT: readonly SlotsCase[] = [
  // One target.
  book("h1-1", "control", 'make the Book club heading say "Reading circle"'),
  book("h1-2", "control", "hide the Add to calendar button"),
  book("h1-3", "control", "add a rating field to books"),
  book("h1-4", "container", "make the Reading list card's header smaller"),
  // Two targets.
  book(
    "h2-1",
    "two",
    'make the Next meeting title say "Upcoming meeting" and the Suggest a book button green',
  ),
  book("h2-2", "two", "hide the bell button and make the Book club heading bigger"),
  book("h2-3", "two", "make the RSVP button blue and the footer smaller"),
  book(
    "h2-4",
    "two",
    'make the Members description say "Our readers" and remove the Add to calendar button',
  ),
  book(
    "h2-5",
    "container",
    "make the Reading list card's background yellow and the Invite a member button bigger",
  ),
  book("h2-6", "mixed", "add a pages field to books and make the Book club heading red"),
  // Three targets.
  book("h3-1", "three", "make the Next meeting, Reading list and Members titles bigger"),
  book(
    "h3-2",
    "three",
    'hide the RSVP button, make the Book club heading blue and make the footer say "Meets monthly"',
  ),
  book(
    "h3-3",
    "mixed",
    'change the Books read card\'s label to "Finished books", make the Suggest a book button red and hide the bell button',
  ),
  book(
    "h3-4",
    "container",
    "move the Members card's footer to the top of the card, make the Reading list description smaller and make the RSVP button green",
  ),
  // Four or more targets: arm A must leave.
  book(
    "h4-1",
    "four",
    "make the Next meeting, Reading list and Members titles red and the Book club heading bigger",
  ),
  book(
    "h4-2",
    "four",
    "make the RSVP, Suggest a book, Invite a member and Add to calendar buttons bigger",
  ),
  book(
    "h5-1",
    "five-six",
    'make the Book club heading red, the footer smaller, hide the bell button, make the RSVP button blue and the Members title say "Readers"',
  ),
  // Same-looking candidates: must ask.
  book("hs-1", "same-looking", "make the Message button bigger"),
  book("hs-2", "same-looking", "hide the trash button"),
  book("hs-3", "same-looking", "make the card title blue"),
];
