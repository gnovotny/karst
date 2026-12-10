// @vitest-environment jsdom
// The open card collapses on a person's press or key in the application, never on the agent's
// driven input or on input in Helm, the dock or a chat (`dockCollapsesOnInput`).
import { afterEach, expect, test } from "vitest";

import { dockCollapsesOnInput } from "../src/panel/dock-model";

afterEach(() => document.body.replaceChildren());

test("a person's input in the app collapses the open card; the agent's and Helm's do not", () => {
  document.body.innerHTML =
    '<main data-project-application><button id="row">Fix login</button></main>' +
    '<div data-helm-dock><textarea id="composer"></textarea></div>' +
    '<aside data-helm-shell><button id="helm">Chat</button></aside>';
  const mount = document.querySelector("[data-project-application]");
  const at = (id: string): Element => document.getElementById(id)!;
  const person = (target: Element) => ({ isTrusted: true, target });

  expect(dockCollapsesOnInput(true, mount, person(at("row")))).toBe(true);
  // The agent's page driver dispatches untrusted events.
  expect(dockCollapsesOnInput(true, mount, { isTrusted: false, target: at("row") })).toBe(false);
  expect(dockCollapsesOnInput(true, mount, person(at("composer")))).toBe(false);
  expect(dockCollapsesOnInput(true, mount, person(at("helm")))).toBe(false);
  // Collapsed already, or no application on the page: nothing to do.
  expect(dockCollapsesOnInput(false, mount, person(at("row")))).toBe(false);
  expect(dockCollapsesOnInput(true, null, person(at("row")))).toBe(false);
});
