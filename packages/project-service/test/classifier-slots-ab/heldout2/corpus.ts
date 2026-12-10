// The second held-out set: 30 requests over the store admin fixture (`app.ts`), an app of tables,
// forms, lists, navigation and a dialog, where the main corpus and the first held-out set are
// card-heavy. Its facts and labels sit beside this file (`facts.json`, `labels.json`), captured
// and labelled as the main corpus is.
import type { SlotsCase, SlotsCaseClass } from "../corpus.js";

const admin = (id: string, kind: SlotsCaseClass, request: string): SlotsCase => ({
  id,
  fixture: "admin",
  class: kind,
  request,
});

export const SLOTS_HELDOUT2: readonly SlotsCase[] = [
  // One target.
  admin("a1-1", "control", 'make the Dashboard heading say "Store overview"'),
  admin("a1-2", "nested", "make the icon next to Customers in the sidebar blue"),
  admin("a1-3", "setting", "disable the Save customer button"),
  admin("a1-4", "mixed", "add a loyalty points field to customers"),
  admin("a1-5", "nested", "make the total in the #1042 row green"),
  admin("a1-6", "setting", "enable the Reports tab"),
  admin("a1-7", "control", "remove the Products link from the top bar"),
  // Two targets.
  admin(
    "a2-1",
    "two",
    'make the Invite a member dialog title say "Invite a teammate" and the Send invite button green',
  ),
  admin("a2-2", "container", "make the sidebar's background gray and the Sign out button smaller"),
  admin("a2-3", "setting", "make the Status column header blue and enable the Previous button"),
  admin(
    "a2-4",
    "two",
    'change the Email field\'s error message to "Enter a work email" and make the Save customer button bigger',
  ),
  admin("a2-5", "nested", "make the Refunded badge red and the Recent orders title bigger"),
  admin(
    "a2-6",
    "mixed",
    "add a notes field to customers and make the Customers link in the sidebar red",
  ),
  admin(
    "a2-7",
    "setting",
    "make the Send invite button outline and the dialog's description smaller",
  ),
  admin(
    "a2-8",
    "nested",
    "make the Cancel button in the invite dialog ghost and the dialog title bigger",
  ),
  // Three targets.
  admin("a3-1", "three", "make the Orders, Customers and Team links in the sidebar bigger"),
  admin(
    "a3-2",
    "three",
    'make the Recent orders title say "Latest orders", hide the Previous button and make the Next button blue',
  ),
  admin(
    "a3-3",
    "nested",
    "make the Edit button in the #1043 row red, the Sam Rivera cell bigger and the Total column header smaller",
  ),
  admin(
    "a3-4",
    "mixed",
    'add a country field to customers, change the Total customers card\'s label to "Customers" and make the Dashboard heading blue',
  ),
  admin(
    "a3-5",
    "setting",
    "make the Phone field required, have the newsletter checkbox checked by default and disable the Save customer button",
  ),
  // Shapes the bounded path cannot edit: every arm must leave.
  admin("au-1", "unsupported", "remove Omar Haddad's row from the team list"),
  admin("au-2", "unsupported", 'rename the Team link in the sidebar to "Staff"'),
  admin("au-3", "unsupported", "show ten orders per page in the Recent orders table"),
  admin("au-4", "unsupported", 'rename the Order column header to "Order number"'),
  // Four targets: arm A must leave.
  admin(
    "a4-1",
    "four",
    "make the Overview, Orders, Products and Settings links in the top bar smaller",
  ),
  // Same-looking candidates: must ask.
  admin("as-1", "same-looking", "make the Orders link bigger"),
  admin("as-2", "same-looking", "hide the Edit button"),
  admin("as-3", "same-looking", 'change the Name field\'s placeholder to "Full name"'),
  admin("as-4", "same-looking", "make the order row's background yellow"),
  admin("as-5", "same-looking", "make the Cancel button red"),
];
