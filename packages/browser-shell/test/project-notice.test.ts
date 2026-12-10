// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import {
  PROJECT_NOTICE_DISMISS_ATTRIBUTE,
  PROJECT_NOTICE_SELECTOR,
  projectNoticeElement,
  writeProjectNotice,
} from "../src/project-notice";

afterEach(() => document.body.replaceChildren());

const notice = () => document.querySelector(PROJECT_NOTICE_SELECTOR);
const dismiss = () =>
  notice()!.querySelector<HTMLButtonElement>(`[${PROJECT_NOTICE_DISMISS_ATTRIBUTE}]`)!;

test("the notice's text is the diagnostic; dismissing hides it until the next one", () => {
  const mount = document.body.appendChild(document.createElement("div"));
  const shown = projectNoticeElement(document, mount);
  expect(shown.previousElementSibling).toBe(mount);
  writeProjectNotice(shown, "KST_AUTHORED_CODE_FAILED: boom {}");
  // The dismiss button adds no text: heals and readers compare `textContent` with what was written.
  expect(shown.textContent).toBe("KST_AUTHORED_CODE_FAILED: boom {}");
  expect(dismiss().getAttribute("aria-label")).toBe("Dismiss");
  // A rewrite keeps one button.
  writeProjectNotice(shown, "KST_HYDRATION_FAILED: other {}");
  expect(shown.querySelectorAll(`[${PROJECT_NOTICE_DISMISS_ATTRIBUTE}]`)).toHaveLength(1);
  expect(projectNoticeElement(document, mount)).toBe(shown);

  dismiss().click();
  expect(notice()).toBeNull();
  // The next diagnostic shows a new notice, after the mount again.
  const next = projectNoticeElement(document, mount);
  writeProjectNotice(next, "KST_AUTHORED_CODE_FAILED: again {}");
  expect(notice()).toBe(next);
  expect(next.previousElementSibling).toBe(mount);
  expect(next.textContent).toBe("KST_AUTHORED_CODE_FAILED: again {}");
});
