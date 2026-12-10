/**
 * With auth enabled, the facts the agent receives at attach name the accepted collections that
 * declare no `access`, read from the accepted snapshot at each attach; with auth disabled they
 * name none. Through the real project runtime and its control-socket attach.
 */
import { rm } from "node:fs/promises";
import { expect, it } from "vitest";
import { nodeDuplexChannel } from "@karst/os/node";
import { PROMPT_FRAGMENTS } from "../../authoring-surface/src/prompt-fragments.gen";
import { attachAgentControl } from "../../cli/src/project/control-client.js";
import {
  HOME_PAGE,
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  submitSource,
  waitForServed,
} from "./history-sourced-fixture.js";

/** The fact as `prompts/project.md` writes it, so its wording stays out of this test. */
const FACT = PROMPT_FRAGMENTS["project:facts"].find((candidate) =>
  candidate.when.some(
    (condition) => "flag" in condition && condition.flag === "openCollections" && condition.present,
  ),
)!.text;
const LEAD = FACT.split("{{")[0]!;
const naming = (names: string) => FACT.replace("{{openCollections}}", names);

/** The home page with `declarations` after it, so one replace of the page is one edit. */
const page = (label: string, declarations: readonly string[]) =>
  `import { collection } from "karst/db";\n${HOME_PAGE(label)}${declarations.join("\n")}\n`;
const open = (name: string) =>
  `export const ${name} = collection("${name}", { title: { type: "text" } });`;
const ruled = (name: string) =>
  `export const ${name} = collection("${name}", { title: { type: "text" } }, { access: { read: "public" } });`;

async function attachedPrompt(fixture: Awaited<ReturnType<typeof historySourcedFixture>>) {
  const { attachment } = await attachAgentControl(fixture.project, nodeDuplexChannel);
  return attachment.prompt;
}

it("names the no-rule collections at each attach with auth enabled: none, some, all, and after an edit", async () => {
  const fixture = await historySourcedFixture({
    opening: true,
    auth: { enabled: true, signup: "open" },
  });
  const started = await startHistorySourcedRuntime(fixture);
  try {
    await waitForServed(started.runtime, 0);
    // No collections at all.
    expect(await attachedPrompt(fixture)).not.toContain(LEAD);

    // No rule: both are named, sorted.
    await submitSource(
      started.runtime,
      HOME_PAGE_PATH,
      page("one", [open("tasks"), open("notes")]),
      "no-rules",
    );
    await waitForServed(started.runtime, 1);
    expect(await attachedPrompt(fixture)).toContain(naming("notes, tasks"));

    // Some rules: an edit that gives one a rule shows at the next attach.
    await submitSource(
      started.runtime,
      HOME_PAGE_PATH,
      page("two", [open("tasks"), ruled("notes")]),
      "some-rules",
    );
    await waitForServed(started.runtime, 2);
    expect(await attachedPrompt(fixture)).toContain(naming("tasks"));

    // All rules: nothing to name.
    await submitSource(
      started.runtime,
      HOME_PAGE_PATH,
      page("three", [ruled("tasks"), ruled("notes")]),
      "all-rules",
    );
    await waitForServed(started.runtime, 3);
    expect(await attachedPrompt(fixture)).not.toContain(LEAD);
  } finally {
    await started.service.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 300_000);

it("adds nothing with auth disabled, whatever the collections declare", async () => {
  const fixture = await historySourcedFixture({ opening: true });
  const started = await startHistorySourcedRuntime(fixture);
  try {
    await waitForServed(started.runtime, 0);
    await submitSource(started.runtime, HOME_PAGE_PATH, page("one", [open("tasks")]), "no-rules");
    await waitForServed(started.runtime, 1);
    expect(await attachedPrompt(fixture)).not.toContain(LEAD);
  } finally {
    await started.service.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 300_000);
