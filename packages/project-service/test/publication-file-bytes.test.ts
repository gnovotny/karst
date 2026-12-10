import { describe, expect, it } from "vitest";
import type { ProjectPublishedFile } from "../src/publication-store.js";
import { projectPublishedFileBytes } from "../src/publication-reader.js";

function file(content: string): ProjectPublishedFile {
  return {
    storageKey: "server/accepted-artifact.json",
    servedPath: "/_server/accepted-artifact.json",
    role: "server-artifact",
    encoding: "base64",
    content,
    digest: `b3:${"0".repeat(32)}`,
  };
}

describe("published binary file decoding", () => {
  it.each(["", "YQ==", "YWI=", "YWJj", "+/8="])("decodes canonical base64 %j", (content) => {
    expect(Buffer.from(projectPublishedFileBytes(file(content))).toString("base64")).toBe(content);
  });

  it.each(["YQ", "YQ=", "YQ===", "YQ==\n", "Y Q==", "YQ==!", "YR==", "YWJ=", "-_8="])(
    "rejects noncanonical base64 %j",
    (content) => {
      expect(() => projectPublishedFileBytes(file(content))).toThrow("is not canonical base64");
    },
  );
});
