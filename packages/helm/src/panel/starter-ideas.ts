// Starter ideas: what the composer's ideas row offers while the project is still the untouched
// empty starter (`BrowserHistoryStatusV1.untouchedStarter`), before any chat has ideas of its own.
// Each is adapted from a live-brief prompt (`tools/live-brief/briefs.json`) that builds in the
// sweeps. A click fills the draft; it never sends. Plain TS: no JSX.

import type { HelmNextStepV1 } from "@karst/chat/protocol";

/** The starter whose untouched project shows these ideas. */
export const STARTER_IDEAS_STARTER = "empty";

/** How many ideas one page shows (`HELM_NEXT_STEPS_MAX`). */
const SHOWN = 3;

export const STARTER_IDEAS: readonly HelmNextStepV1[] = Object.freeze([
  {
    label: "Todo app",
    prompt:
      "Build a simple todo app. I can add a todo, mark it done and delete it, and the list survives a reload. Keep everything on the home page. Start with three sample todos.",
  },
  {
    label: "Bakery website",
    prompt:
      "Build the website for an independent sourdough bakery, open Wednesday to Sunday 8am-3pm. Show a small daily menu with prices, the opening hours and the address.",
  },
  {
    label: "Reading list",
    prompt:
      "Build a reading list app. Books have a title, an author and a read checkbox. Show the books in a list on the home page. Start with three sample books.",
  },
  {
    label: "Kanban board",
    prompt:
      "Build a kanban board for a small team. A card has a title and an assignee, and sits in one of three columns: To do, In progress or Done. The home page shows the board with the three columns side by side; I can add a card and move it between columns.",
  },
  {
    label: "Cafe menu",
    prompt:
      "Build a menu site for a neighbourhood cafe. A menu item has a name, a category (coffee, tea, pastries or lunch), a price and a short description. The home page is the public menu, grouped by category.",
  },
  {
    label: "Plant stock list",
    prompt:
      "Build a stock list for a plant nursery. A plant has a name, a pot size, a price and a number in stock. The home page lists the plants; I can add a plant and change its stock.",
  },
  {
    label: "Tool library",
    prompt:
      "Build a tool library for our street. A tool has a name and a short description. A loan has a tool, the borrower's name and a due date. The home page lists the tools and shows which are on loan.",
  },
  {
    label: "Recipe box",
    prompt:
      "Build a recipe box. A recipe has a title, its ingredients with quantities and its steps. The home page lists the recipes, and a recipe's page shows its ingredients and steps.",
  },
  {
    label: "Support dashboard",
    prompt:
      "Build a support dashboard for a small IT team. A ticket has a title, a requester name, a priority (low, normal or urgent) and a status (open, in progress or resolved). The home page shows a count of tickets in each status and the open tickets.",
  },
  {
    label: "Class bookings",
    prompt:
      "Build a booking site for a small yoga studio. A class has a name, a day and time, and a capacity. The home page lists the upcoming classes, and a visitor can book a spot by giving their name and email.",
  },
]);

/** `SHOWN` distinct ideas in random order; `random` returns [0, 1). */
export function pickStarterIdeas(random: () => number = Math.random): readonly HelmNextStepV1[] {
  const pool = [...STARTER_IDEAS];
  const picked: HelmNextStepV1[] = [];
  while (picked.length < SHOWN && pool.length > 0)
    picked.push(pool.splice(Math.floor(random() * pool.length), 1)[0]!);
  return Object.freeze(picked);
}
