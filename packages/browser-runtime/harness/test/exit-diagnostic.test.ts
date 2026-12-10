import { describe, expect, it } from "vitest";
import { failedModuleFetch, lastCodedStderrCode } from "../../web/exit-diagnostic.js";

describe("supervisor exit diagnostic", () => {
  it("takes the code of the service process's final stderr line", () => {
    const stderr = [
      "host-accepted-history-0f: QuotaExceededError: storage full",
      "KST_PROJECT_HOST_OPERATION_FAILED: project foundation host operation failed [fault=system repair=report-system-fault params={}]",
      "KST_HISTORY_LOCATION_NOT_EMPTY: project history initialization requires an absent or empty location at /workspace/.karst/state/accepted-history " +
        '[fault=system repair=select-empty-project-history params={"action":"select-absent-or-empty-location"}]\r',
      "",
      "",
    ].join("\n");
    expect(lastCodedStderrCode(stderr)).toBe("KST_HISTORY_LOCATION_NOT_EMPTY");
  });

  it("ignores an earlier coded line when the final line is not coded", () => {
    expect(
      lastCodedStderrCode(
        "KST_HISTORY_LOCATION_NOT_EMPTY: refused\nError: later uncoded crash\n    at main (bin.js:1:1)\n",
      ),
    ).toBeUndefined();
  });

  it("finds no code in uncoded output or a code that does not start its line", () => {
    expect(lastCodedStderrCode("")).toBeUndefined();
    expect(
      lastCodedStderrCode("Error: boom\n  cause KST_HISTORY_LOCATION_NOT_EMPTY: nested\n"),
    ).toBeUndefined();
    expect(lastCodedStderrCode("kst_x: long\n")).toBeUndefined();
    expect(lastCodedStderrCode(undefined)).toBeUndefined();
  });

  it("tells the bin boundary's failed module fetch from every other final line", () => {
    const tail =
      ' [fault=system repair=report-system-fault params={"component":"project-foundation","reason":"uncoded-failure"}]';
    const chrome =
      "KST_PROJECT_HOST_OPERATION_FAILED: project foundation failed at the bin boundary: Failed to fetch dynamically imported module: " +
      "http://127.0.0.1:4002/host/image-v/abc/karst/dist/commands-MRGNXUKQ.js" +
      tail;
    const firefox =
      "KST_PROJECT_HOST_OPERATION_FAILED: project foundation failed at the bin boundary: error loading dynamically imported module: " +
      "http://127.0.0.1:4002/host/image-v/abc/karst/dist/commands-MRGNXUKQ.js" +
      tail;
    expect(failedModuleFetch(`noise\n${chrome}\r\n\n`)).toBe(true);
    expect(failedModuleFetch(firefox)).toBe(true);
    // Another KST_PROJECT_HOST_OPERATION_FAILED, the same words elsewhere, and a fetch failure that was not the final line.
    expect(
      failedModuleFetch(
        "KST_PROJECT_HOST_OPERATION_FAILED: project foundation failed at the bin boundary: boom" +
          tail,
      ),
    ).toBe(false);
    expect(
      failedModuleFetch(
        "KST_PROJECT_HOST_OPERATION_FAILED: project foundation host operation failed: Failed to fetch dynamically imported module: x",
      ),
    ).toBe(false);
    expect(failedModuleFetch(`${chrome}\nKST_HISTORY_LOCATION_NOT_EMPTY: refused\n`)).toBe(false);
    expect(failedModuleFetch(undefined)).toBe(false);
  });

  it("tells the authoring Worker's failed entry module fetch from its other failures", () => {
    // The guest thread's import error crosses the wire as EIO with the browser's text
    // (`wire/error.ts`), and `serving-thread.ts` reports it as KST_RUNTIME_OPERATION_FAILED.
    const line = (cause: string) => {
      const evidence = `the authoring Worker failed: EIO: i/o error (TypeError: ${cause})`;
      return (
        `KST_RUNTIME_OPERATION_FAILED: project runtime operation failed (authoring-worker): ${evidence}` +
        ` [fault=system repair=report-system-fault params=${JSON.stringify({ component: "authoring-worker", evidence })}]`
      );
    };
    const url = "http://127.0.0.1:4173/host/image-v/abc/karst/dist/authoring-worker.js";
    expect(
      failedModuleFetch(`${line(`Failed to fetch dynamically imported module: ${url}`)}\n`),
    ).toBe(true);
    expect(failedModuleFetch(line(`error loading dynamically imported module: ${url}`))).toBe(true);
    // Another authoring Worker failure, and another component's module fetch.
    expect(failedModuleFetch(line("Cannot read properties of undefined"))).toBe(false);
    expect(
      failedModuleFetch(
        "KST_RUNTIME_OPERATION_FAILED: project runtime operation failed (boundary-channel): Failed to fetch dynamically imported module: x",
      ),
    ).toBe(false);
    expect(
      failedModuleFetch(
        "KST_RUNTIME_OPERATION_FAILED: project runtime operation failed (authoring-worker): the authoring Worker exited with code 1",
      ),
    ).toBe(false);
  });
});
