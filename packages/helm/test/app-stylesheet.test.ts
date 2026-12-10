// Saving an Appearance edit of the app stylesheet. The text edits themselves are
// `@karst/authoring-surface/app-stylesheet`'s (its own test).
import { describe, expect, test } from "vitest";
import type {
  AppStylesheetWriteReplyV1,
  AppStylesheetWriteRequestV1,
} from "../src/app-stylesheet-protocol";
import { settingsNote } from "../src/panel/settings-note";
import {
  withAppDefaultMode,
  withAppThemePreset as withAppTheme,
} from "@karst/authoring-surface/app-stylesheet";
import { saveAppStylesheet } from "../src/panel/app-stylesheet";
import type { AppStylesheetChannel } from "../src/panel/app-stylesheet-channel";
import type { ApplicationReply } from "../src/panel/application-channel";

const MOVED = {
  code: "KST_SOURCE_TARGET_STALE",
  fault: "user",
  message: "The project basis moved",
} as const;

const STARTER = `@import "tailwindcss";
@import "karst/catalog/theme.css";

@layer base {
  body {
    margin: 0;
  }
}
`;

describe("saving an edit", () => {
  const basis = (seq: number) => ({ kind: "project", snapshot: { seq } }) as never;
  const sheet = {
    revision: 1,
    outcome: "stylesheet",
    basis: basis(1),
    path: "src/app.css",
    text: STARTER,
  } as const;
  function channel(write: ApplicationReply<AppStylesheetWriteReplyV1>) {
    const writes: AppStylesheetWriteRequestV1[] = [];
    const served: AppStylesheetChannel = {
      stylesheet: async () => ({ kind: "served", value: sheet }),
      writeStylesheet: async (request) => {
        writes.push(request);
        return write;
      },
    };
    return { served, writes };
  }
  const saved = {
    kind: "served",
    value: { revision: 1, outcome: "saved", basis: basis(2), diagnostics: [] },
  } as const;

  test("reads at the head, writes the edited text at that basis and answers the saved sheet", async () => {
    const f = channel(saved);
    const result = await saveAppStylesheet(
      f.served,
      (text) => withAppTheme(text, "mono"),
      "App theme: Mono",
      () => "r1",
    );
    expect(f.writes).toEqual([
      {
        requestId: "r1",
        basis: basis(1),
        path: "src/app.css",
        text: withAppTheme(STARTER, "mono"),
        title: "App theme: Mono",
      },
    ]);
    expect(result).toEqual({
      kind: "saved",
      sheet: { ...sheet, basis: basis(2), text: withAppTheme(STARTER, "mono") },
    });
  });

  test("an edit that changes nothing writes nothing; a refusal keeps its diagnostics; an unknown outcome is a message", async () => {
    const f = channel(saved);
    expect(
      await saveAppStylesheet(
        f.served,
        (text) => text,
        "t",
        () => "r1",
      ),
    ).toEqual({
      kind: "unchanged",
      sheet,
    });
    expect(f.writes).toEqual([]);
    const refused = channel({
      kind: "refused",
      diagnostics: [
        { code: "KST_SOURCE_TARGET_STALE", fault: "user", message: "The project basis moved" },
      ],
    });
    expect(
      await saveAppStylesheet(
        refused.served,
        (text) => withAppTheme(text, "mono"),
        "t",
        () => "r1",
      ),
    ).toEqual({
      kind: "failed",
      problem: settingsNote("", [MOVED]),
    });
    const lost = channel({ kind: "unknown", message: "The change may not have been saved: boom" });
    expect(
      await saveAppStylesheet(
        lost.served,
        (text) => withAppTheme(text, "mono"),
        "t",
        () => "r1",
      ),
    ).toEqual({
      kind: "failed",
      problem: settingsNote("The change may not have been saved: boom"),
    });
  });

  test("an edit the stylesheet's form refuses fails with its message and writes nothing", async () => {
    const f = channel(saved);
    const heavy = { ...sheet, text: `${STARTER}html { --karst-color-mode: light !important; }\n` };
    const served: AppStylesheetChannel = {
      ...f.served,
      stylesheet: async () => ({ kind: "served", value: heavy }),
    };
    const result = await saveAppStylesheet(
      served,
      (text) => withAppDefaultMode(text, "dark"),
      "t",
      () => "r1",
    );
    expect(result.kind).toBe("failed");
    expect(result.kind === "failed" && result.problem.text).toMatch(/outweighs/u);
    expect(f.writes).toEqual([]);
  });

  test("a stale refusal rereads at the new head and applies the edit there once more, under a new request id", async () => {
    const stale = {
      kind: "refused",
      diagnostics: [
        { code: "KST_SOURCE_TARGET_STALE", fault: "user", message: "The project basis moved" },
      ],
    } as const;
    const moved = { ...sheet, basis: basis(3), text: `${STARTER}/* moved */\n` };
    const run = (writesAnswer: ApplicationReply<AppStylesheetWriteReplyV1>[]) => {
      const reads = [sheet, moved, moved];
      const writes: AppStylesheetWriteRequestV1[] = [];
      const served: AppStylesheetChannel = {
        stylesheet: async () => ({ kind: "served", value: reads.shift()! }),
        writeStylesheet: async (request) => {
          writes.push(request);
          return writesAnswer.shift()!;
        },
      };
      let id = 0;
      const ids = () => `r${++id}`;
      return { served, writes, ids };
    };
    const once = run([stale, saved]);
    expect(
      await saveAppStylesheet(once.served, (text) => withAppTheme(text, "mono"), "t", once.ids),
    ).toEqual({
      kind: "saved",
      sheet: { ...moved, basis: basis(2), text: withAppTheme(moved.text, "mono") },
    });
    expect(once.writes.map(({ requestId, basis, text }) => ({ requestId, basis, text }))).toEqual([
      { requestId: "r1", basis: basis(1), text: withAppTheme(STARTER, "mono") },
      { requestId: "r2", basis: basis(3), text: withAppTheme(moved.text, "mono") },
    ]);
    const twice = run([stale, stale, saved]);
    expect(
      await saveAppStylesheet(twice.served, (text) => withAppTheme(text, "mono"), "t", twice.ids),
    ).toEqual({
      kind: "failed",
      problem: settingsNote("", [MOVED]),
    });
    expect(twice.writes).toHaveLength(2);
  });
});
