import { afterEach, expect, test, vi } from "vitest";
import { markAuthoredThrow, serverErrorAnswer } from "../src/standalone-scope";

afterEach(() => {
  vi.restoreAllMocks();
});

// With a configureServerErrors hook installed Solid logs nothing itself, so the hook logs every
// failure Solid would have: a failed request and a failed hydration serialization.
test.each(["failed", "serialize"])("logs the original failure Solid reports as %s", (handling) => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const failure = new TypeError("x is not a function");
  expect(serverErrorAnswer(failure, { handling })).toBeUndefined();
  expect(logged).toHaveBeenCalledWith(failure);
});

test("logs nothing for a failure Solid does not log itself", () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  serverErrorAnswer(new Error("caught by the caller"), { handling: "thrown" });
  expect(logged).not.toHaveBeenCalled();
});

test("answers the app's own throw with its message, coded as Karst codes it", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const thrown = markAuthoredThrow(new Error("A due date is required for tasks."));
  const answer = serverErrorAnswer(thrown, { handling: "failed" });
  expect(answer?.message).toBe("A due date is required for tasks.");
  expect(answer).toMatchObject({ code: "KST_UNCAUGHT_THROW", fault: "user" });
});
