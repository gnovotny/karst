// pim-agent's FileIcon test (MIT, `src/panel/pim-agent-upstream/`), its values Helm's icons: the groups
// the accepted view never lists take the plain file icon.

import { expect, test } from "vitest";

import { FileIcon } from "../src/panel/file-icon";

test("file picks the specific group before falling back to code", () => {
  expect(
    Object.fromEntries(
      [
        "README.md",
        "package.json",
        "build.sh",
        "logo.svg",
        "App.ts",
        "Main.hs",
        "build.zig",
        ".oxfmtrc.json",
        ".npmrc",
        ".env.local",
        "bun.lock",
        "Dockerfile",
        "README",
      ].map((name) => [name, FileIcon.file(name)]),
    ),
  ).toEqual({
    "README.md": "file-text",
    "package.json": "file",
    "build.sh": "file",
    "logo.svg": "file-image",
    "App.ts": "file-code",
    "Main.hs": "file-code",
    "build.zig": "file-code",
    ".oxfmtrc.json": "file",
    ".npmrc": "file",
    ".env.local": "file",
    "bun.lock": "lock",
    Dockerfile: "file",
    README: "file",
  });
});

test("a folder is open or closed", () => {
  expect([FileIcon.folder(true), FileIcon.folder(false)]).toEqual(["folder-open", "folder"]);
});
