/**
 * What the app request journeys in Chrome share (`app-observe-browser.test.ts`,
 * `app-act-browser.test.ts`): a tab whose chat commands are recorded and can be held at the
 * network, a scripted tool call whose result the case reads, readers of a result, and the
 * file-pages project with the built catalog and the CRUD pages.
 */
import { expect } from "vitest";
import type { Page } from "playwright";

import { readStarter } from "@karst/catalog/starters";

import { CHECKOUT_STARTERS } from "../checkout-starters.js";
import { waitForServed, type Lane } from "./program-lifecycle.js";
import {
  PANEL,
  deferred,
  openTab,
  surfacesFixture,
  type Deferred,
  type PwBrowser,
  type ScriptStep,
  type Tab,
} from "./program-surfaces.js";

export type Json = Record<string, any>;

export const PROJECT = { kind: "project" } as const;
export const COMMANDS = /\/__karst\/conversations\/[^/]+\/commands$/u;
export const CARRIER = "/__karst/mux";
export const PAGE_EVENTS = "/__karst/project/page-events";
export const TAB_HEADER = "x-karst-project-tab";
export const FRAME_BOX = "[data-agent-frame-box]";
export const AGENT = { protocols: ["patch", "source-edit"] } as const;

// ---- pages ----

export interface Command {
  readonly at: number;
  readonly type: string;
  readonly body: Json;
}

export type OpenTab = Tab & {
  readonly pw: Page;
  /** Every chat command the tab's documents posted. */
  readonly commands: Command[];
  /** The tab header of every carrier the tab's documents opened. */
  readonly carriers: (string | undefined)[];
  /** The body of every page-events post the tab's documents sent. */
  readonly events: string[];
  /** Commands held at the network: the next one of each type waits for its hold. */
  readonly gates: {
    readonly type: string;
    readonly hold: Deferred;
    readonly held: Deferred;
    readonly when: (body: Json) => boolean;
  }[];
};

/**
 * A tab on `address`, opened from `from` (a browser opens it in a fresh context), with its chat
 * commands and carrier opens recorded from its first request. `prepare` runs on the page before
 * it loads; `init` runs in it before the page's own scripts.
 */
export async function watchedTab(
  from: { newPage(): Promise<unknown> },
  address: string,
  init?: () => void,
  prepare?: (page: Page) => Promise<void>,
): Promise<OpenTab> {
  const commands: Command[] = [];
  const carriers: (string | undefined)[] = [];
  const events: string[] = [];
  const opener = {
    newPage: async () => {
      const page = (await from.newPage()) as Page;
      page.on("request", (request) => {
        const at = new URL(request.url()).pathname;
        if (request.method() === "GET" && at === CARRIER)
          carriers.push(request.headers()[TAB_HEADER]);
        if (request.method() === "POST" && at === PAGE_EVENTS)
          events.push(request.postData() ?? "");
        if (request.method() !== "POST" || !COMMANDS.test(at)) return;
        let body: Json = {};
        try {
          body = ((request.postDataJSON() as Json | null)?.command as Json | undefined) ?? {};
        } catch {
          /* not JSON */
        }
        commands.push({ at: Date.now(), type: String(body.type), body });
      });
      await prepare?.(page);
      return page;
    },
  } as unknown as PwBrowser;
  const tab = await openTab(opener, address, init);
  return Object.assign(tab, {
    pw: tab.page as unknown as Page,
    commands,
    carriers,
    events,
    gates: [],
  });
}

/**
 * Holds the tab's next `type` command at the network: `held` resolves when the page posted it,
 * `release` lets it reach the host. `holds` receives the hold, so a case's cleanup releases it. A
 * held `app_started` keeps the page's run waiting with its frame shown while the host hears
 * nothing; a held `app_result` keeps the request open on the host after the page finished (the
 * page hides its frame when it posts its answer); a held `app_step` keeps an act before that step.
 * `when` narrows which command of the type is held.
 */
export async function holdCommand(
  tab: OpenTab,
  type: string,
  holds: Deferred[],
  when: (body: Json) => boolean = () => true,
) {
  if (tab.gates.length === 0)
    await tab.pw.route(COMMANDS, async (route) => {
      let posted: Json | undefined;
      try {
        posted = (route.request().postDataJSON() as Json | null)?.command as Json | undefined;
      } catch {
        posted = undefined;
      }
      const at = tab.gates.findIndex((gate) => gate.type === posted?.type && gate.when(posted));
      if (at >= 0) {
        const [gate] = tab.gates.splice(at, 1);
        gate!.held.resolve();
        await gate!.hold.promise;
      }
      // The document that posted it may be gone (a reload under the hold).
      await route.continue().catch(() => undefined);
    });
  const gate = { type, hold: deferred(), held: deferred(), when };
  tab.gates.push(gate);
  holds.push(gate.hold);
  return { held: gate.held.promise, release: gate.hold.resolve };
}

/** The tab's address: path, query and hash. */
export const address = (tab: OpenTab) =>
  tab.pw.evaluate(() => `${location.pathname}${location.search}${location.hash}`);

/** The panel's text: its tool rows read their done wording there. */
export const panelText = (tab: OpenTab, panel = PANEL) =>
  tab.pw.evaluate((at) => document.querySelector(at)?.textContent ?? "", panel);

/** The app commands the tab's documents posted, in order. */
export const typesOf = (tab: OpenTab) =>
  tab.commands.map((command) => command.type).filter((type) => type.startsWith("app_"));

export const untilFrameGone = (tab: OpenTab) =>
  tab.until(
    "the frame never hid",
    (selector) => document.querySelector(selector) === null,
    FRAME_BOX,
  );

// ---- the script ----

/**
 * A call whose result the case reads afterwards; the provider only records it. `args` is read
 * when the model sends the call, after the previous call's result arrived: a getter can name what
 * that result holds.
 */
export function call(
  name: string,
  args: Readonly<Record<string, unknown>>,
  into: Json[],
): ScriptStep {
  return {
    kind: "call",
    name,
    arguments: args,
    expectResult: (result) => {
      into.push(result);
    },
  };
}

/** The reason of a refused result's one KST_APP_OBSERVATION_UNAVAILABLE diagnostic. */
export function refusal(result: Json | undefined): unknown {
  expect(result, "the call's result never reached the model").toBeDefined();
  expect(result, JSON.stringify(result)).toMatchObject({
    outcome: "refused",
    diagnostics: [{ code: "KST_APP_OBSERVATION_UNAVAILABLE" }],
  });
  return result!.diagnostics[0].repair?.params?.reason;
}

/** A row's words: a JSON string is one word, anything else splits at spaces. */
const wordsOf = (row: string): string[] => row.match(/"(?:[^"\\]|\\.)*"|\S+/gu) ?? [];

/**
 * The tail of a row's words from its `@`: the source site (` @ <site>`) and its uses, nearest
 * first (` < <site>` each), as their text; a JSON-quoted site reads as the string it quotes.
 */
function sitesOf(words: readonly string[]): {
  readonly source?: string;
  readonly uses?: readonly string[];
} {
  const at = words.indexOf("@");
  if (at < 0) return {};
  const sites: string[][] = [[]];
  for (const word of words.slice(at + 1))
    if (word === "<") sites.push([]);
    else sites.at(-1)!.push(word);
  const [source, ...uses] = sites.map(([first, ...rest]) =>
    [first!.startsWith('"') ? (JSON.parse(first!) as string) : first!, ...rest].join(" "),
  );
  return { source: source!, ...(uses.length === 0 ? {} : { uses }) };
}

/** Throws unless `words[at]` ends the row or starts its `@` source: a grammar drift fails here. */
function sitesFrom(row: string, words: readonly string[], at: number) {
  if (at < words.length && words[at] !== "@")
    throw new Error(`row ${JSON.stringify(row)} has ${JSON.stringify(words[at])} before its @`);
  return sitesOf(words);
}

/**
 * One text row of an observation: its text, whether it is on screen, and its source. A row that
 * holds a table's or a list's rows may have no text of its own; each line under it (led by two
 * spaces) is its text as written, cells joined by ` | `.
 */
export function textRow(row: string): Json {
  if (row.startsWith("  ")) return { text: row.slice(2) };
  const words = wordsOf(row);
  const texts = words[0]?.startsWith('"') === true ? 1 : 0;
  const offscreen = words[texts] === "offscreen";
  return {
    text: texts === 1 ? (JSON.parse(words[0]!) as string) : "",
    ...(offscreen ? {} : { inViewport: true }),
    ...sitesFrom(row, words, texts + (offscreen ? 1 : 0)),
  };
}

/**
 * The members a target row words after its name, in the order the row writes them: each word's
 * rank, so a member out of order or unknown fails.
 */
const TARGET_MEMBER_RANK: Readonly<Record<string, number>> = {
  value: 0,
  filled: 0,
  "->": 1,
  disabled: 2,
  checked: 3,
  mixed: 3,
  expanded: 4,
  collapsed: 4,
  selected: 5,
  top: 6,
  offscreen: 7,
};

/** The texts of an observation's text rows. */
export function rowsOf(result: Json | undefined): string[] {
  expect(result, "the call's result never reached the model").toBeDefined();
  expect(result, JSON.stringify(result).slice(0, 2000)).toMatchObject({ outcome: "ok" });
  return (result!.page.text as string[]).map((row) => textRow(row).text as string);
}

/**
 * An observation's target rows, each line read back into the members it words (`<t> <role>
 * [<type>] <name>`, `value` or `filled`, `->` href, the states, `top`, `offscreen` as no
 * `inViewport`, the `@` source and `<` uses). An empty name reads as none. A word out of the row's
 * order, or one the grammar does not have, throws.
 */
export function targetsOf(result: Json | undefined): Json[] {
  expect(result, "the call's result never reached the model").toBeDefined();
  expect(result, JSON.stringify(result).slice(0, 2000)).toMatchObject({ outcome: "ok" });
  return ((result!.page.targets ?? []) as string[]).map((line) => {
    const words = wordsOf(line);
    // The type is a bare word; the name is always JSON-quoted.
    const typed = !words[2]!.startsWith('"');
    const name = JSON.parse(words[typed ? 3 : 2]!) as string;
    const row: Json = {
      t: Number(words[0]),
      role: words[1],
      ...(typed ? { type: words[2] } : {}),
      ...(name === "" ? {} : { name }),
    };
    let inViewport = true;
    let rank = -1;
    let at = typed ? 4 : 3;
    for (; at < words.length && words[at] !== "@"; at += 1) {
      const word = words[at]!;
      const next = TARGET_MEMBER_RANK[word];
      if (next === undefined || next <= rank)
        throw new Error(`target ${JSON.stringify(line)}: ${JSON.stringify(word)} out of order`);
      rank = next;
      if (word === "value") row.value = JSON.parse(words[++at]!);
      else if (word === "->") row.href = JSON.parse(words[++at]!);
      else if (word === "mixed") row.checked = "mixed";
      else if (word === "expanded" || word === "collapsed") row.expanded = word === "expanded";
      else if (word === "offscreen") inViewport = false;
      else row[word] = true;
    }
    return {
      ...row,
      ...(inViewport ? { inViewport: true } : {}),
      ...sitesFrom(line, words, at),
    };
  });
}

// ---- the catalog project ----

/** The `empty` starter (file pages, the built catalog) with `pages` over its files. */
export function catalogFixture(pages: Readonly<Record<string, string>>) {
  const starter = readStarter("empty", CHECKOUT_STARTERS);
  return surfacesFixture(
    {
      ...Object.fromEntries(starter.files.map((file) => [file.path, file.content])),
      ...pages,
    },
    { routing: starter.routing, agent: AGENT },
    { builtCatalog: true },
  );
}

let invocation = 0;
/** One project agent tool call made by the test, not by a conversation; its structured result. */
export async function projectTool(
  at: Lane,
  name: string,
  args: Record<string, unknown>,
): Promise<Json> {
  const result = await at.runtime.agentComposition.surface.call(name, args, {
    revision: 1,
    transport: "mcp",
    attachment: { revision: 1, client: "pi", key: "app-requests" },
    invocationId: `ati1_b3:${(++invocation).toString(16).padStart(32, "0")}`,
  });
  const answer = result as { structuredContent?: Json };
  return answer.structuredContent ?? (answer as Json);
}

/** The task list page's `CollectionPage` instance and the key of its `RecordList` child. */
export interface TasksList {
  readonly id: string;
  readonly childKey: string;
}

/**
 * The CRUD pages: a `people` collection and a `tasks` area whose list has filters, a search and a
 * bulk action (so each row has a checkbox), with three people and three tasks.
 */
export async function buildCatalogProject(at: Lane): Promise<TasksList> {
  const write = async (operations: readonly Json[]): Promise<void> => {
    const result = await projectTool(at, "application_write", { operations });
    expect(result.status, JSON.stringify(result)).toBe("saved");
    await waitForServed(at, result.savedBasis.snapshot.head.seq);
  };
  const seed = async (collection: string, data: readonly Json[]): Promise<string[]> => {
    const created = await projectTool(at, "data_create", { collection, data });
    expect(created.outcome, JSON.stringify(created)).toBe("created");
    return created.ids as string[];
  };
  await write([
    {
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection: "people",
        titleField: "name",
        fields: [{ name: "name", type: "text", required: true }],
      },
    },
  ]);
  await write([
    {
      kind: "recipe.expand",
      recipe: "TaskArea",
      params: {
        area: "tasks",
        collection: "task",
        withDueDate: false,
        withNotes: false,
        assignees: "people",
      },
    },
  ]);
  const instances = (await projectTool(at, "template_instance_list", {})).instances as {
    id: string;
    path: string;
  }[];
  const id = instances.find((row) => row.path === "src/routes/tasks/index.tsx")!.id;
  const read = await projectTool(at, "template_instance_read", { id });
  const tasksList = { id, childKey: read.instance.record.fills.list.key as string };
  await write([
    {
      kind: "instance.update",
      id,
      changes: {
        fills: {
          list: {
            kind: "child-template",
            key: tasksList.childKey,
            template: { library: "RecordList" },
            fills: {
              filterFields: {
                kind: "literal",
                value: [
                  { name: "status", label: "Status", kind: "enum" },
                  { name: "assigneeId", label: "Assignee", kind: "relationship" },
                ],
              },
              searchPlaceholder: { kind: "literal", value: "Search tasks" },
              bulkAction: {
                kind: "child-template",
                key: "c:bulk",
                template: { library: "BulkRemoveAction" },
                fills: { selectedIds: { kind: "scope-binding", name: "selectedIds" } },
              },
            },
          },
        },
      },
    },
  ]);
  const people = await seed("people", [
    { name: "Ada Lovelace" },
    { name: "Grace Hopper" },
    { name: "Linus Torvalds" },
  ]);
  await seed("task", [
    { title: "Draft the plan", status: "todo", priority: "high", assigneeId: people[0] },
    { title: "Review the design", status: "doing", priority: "normal", assigneeId: people[1] },
    { title: "Write the tests", status: "todo", priority: "low" },
  ]);
  return tasksList;
}
