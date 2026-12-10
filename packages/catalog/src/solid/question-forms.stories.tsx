import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { ChoicesForm, type ChoicesFormQuestion } from "./question-forms";

const meta = { title: "Catalog/ChoicesForm" } satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

const AUTH: ChoicesFormQuestion = {
  question: "Which auth approach should we use?",
  why: "Sign-in for the desktop app and the web client.",
  options: [
    {
      label: "Session cookies",
      description: "Best fit for the desktop session.",
      recommended: true,
    },
    { label: "JWT bearer", description: "Useful for clients that manage their own token." },
    { label: "OAuth only", description: "Require an external identity provider." },
  ],
};
const CHECKS: ChoicesFormQuestion = {
  question: "Which checks should run before the release?",
  options: [
    { label: "Unit tests", description: "Run the test files of the changed code." },
    { label: "Type check", description: "Check the types of the changed projects." },
    { label: "Smoke test", description: "Start the app and try the new feature." },
  ],
  allow_multiple: true,
  allow_custom: false,
};
const NOTES: ChoicesFormQuestion = { question: "Anything else the release notes should say?" };

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const ok = async () => {
  await wait(500);
  return { ok: true } as const;
};

// About a chat bubble's width; the catalog form fills its container.
const Frame = (props: { children: unknown }) => (
  <div class="w-[32rem] max-w-full p-6">{props.children as never}</div>
);

/** Three questions, one per page: pick an option (or press its letter) and the next one moves in. */
export const MultipleQuestions: Story = {
  render: () => (
    <Frame>
      <ChoicesForm questions={[AUTH, CHECKS, NOTES]} submit={ok} skip={() => wait(300)} />
    </Frame>
  ),
};

/** One question: a pick sends it, after the short hold that shows the pick. */
export const SingleQuestion: Story = {
  render: () => (
    <Frame>
      <ChoicesForm questions={[AUTH]} submit={ok} skip={() => wait(300)} />
    </Frame>
  ),
};

/** Checkboxes: letters toggle, "Choose all that apply." under the question, no typed row. */
export const MultiSelect: Story = {
  render: () => (
    <Frame>
      <ChoicesForm questions={[CHECKS]} submit={ok} skip={() => wait(300)} />
    </Frame>
  ),
};

/** A question without options is its typed row alone. */
export const TypedAnswer: Story = {
  render: () => (
    <Frame>
      <ChoicesForm questions={[NOTES]} submit={ok} skip={() => wait(300)} />
    </Frame>
  ),
};

/** The summary of answers sent: letters in the success tint, a skipped question marked. */
export const Answered: Story = {
  render: () => (
    <Frame>
      <ChoicesForm
        questions={[AUTH, CHECKS, NOTES]}
        submit={ok}
        skip={() => {}}
        resolution={{
          status: "answered",
          answers: [
            { question: AUTH.question, selected: ["Session cookies"], custom: "" },
            { question: CHECKS.question, selected: ["Unit tests", "Smoke test"], custom: "" },
            { question: NOTES.question, selected: [], custom: "" },
          ],
        }}
      />
    </Frame>
  ),
};

/** Left to the defaults with "Use your defaults". */
export const Defaults: Story = {
  render: () => (
    <Frame>
      <ChoicesForm
        questions={[AUTH, CHECKS]}
        submit={ok}
        skip={() => {}}
        resolution={{ status: "skipped" }}
      />
    </Frame>
  ),
};

/** Done pressed on a form whose host has not answered yet. */
export const Sending: Story = {
  render: () => {
    setTimeout(() => {
      const custom = document.querySelector<HTMLInputElement>("[data-choices-custom]");
      if (custom === null) return;
      custom.value = "Mention the new sign-in page";
      custom.dispatchEvent(new InputEvent("input", { bubbles: true }));
      setTimeout(() => {
        [...document.querySelectorAll<HTMLButtonElement>("footer button")]
          .find((button) => button.textContent?.trim() === "Done")
          ?.click();
      }, 50);
    }, 100);
    return (
      <Frame>
        <ChoicesForm questions={[NOTES]} submit={() => new Promise(() => {})} skip={() => {}} />
      </Frame>
    );
  },
};

/** The host refused an answer: its issue shows on the question's page. */
export const HostIssue: Story = {
  render: () => {
    setTimeout(() => {
      [...document.querySelectorAll<HTMLButtonElement>("footer button")]
        .find((button) => button.textContent?.trim() === "Skip")
        ?.click();
    }, 100);
    return (
      <Frame>
        <ChoicesForm
          questions={[AUTH]}
          submit={async () => ({
            ok: false,
            issues: [
              { path: [0, "selected"], expected: "one option: this question needs an answer" },
            ],
          })}
          skip={() => {}}
        />
      </Frame>
    );
  },
};
