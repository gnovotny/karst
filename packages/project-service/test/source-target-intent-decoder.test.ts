import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { authoredSiteHandleTag } from "@karst/atlas";
import { ownApplicationWriteRequestV1 } from "@karst/authoring-surface/application-projection-contract";
import {
  PATCH_SOURCE_ADAPTER_V3,
  SOURCE_EDIT_ADAPTER_V2,
} from "@karst/authoring-surface/source-format-adapters";
import {
  applicationCallInputKeyV1,
  sameCallInputKeyV1,
  sourceCallInputKeyV1,
} from "../src/source-target-call-session.js";
import {
  createApplicationWriteIntentDecoderV1,
  createSourceTargetIntentDecoderV1,
  type ApplicationWriteIntentV1,
} from "../src/source-target-intent-decoder.js";

/** A program conversation's own program: its omitted target. */
const program = { kind: "program" as const, programId: "demo" };
const basis = { kind: "program" as const, intent: "create" as const, head: null };
const scoped = { defaultTarget: program };
const files = [
  {
    kind: "write",
    path: "karst-programs/demo/Main.tsx",
    source: 'export function Card() { return <p title="a\\b">Hello</p>; }\n',
  },
];

const PATCH = "*** Begin Patch\n*** Delete File: karst-programs/demo/Main.tsx\n*** End Patch\n";

describe("exact standard-tool argument previews", () => {
  it("reveals only received whole-file source characters with an exact preceding destination", () => {
    const decoder = createSourceTargetIntentDecoderV1({
      toolName: "source_edit",
      partialComponentPreviews: true,
    });
    decoder.push(
      '{"target":' +
        JSON.stringify(program) +
        ',"files":[{"kind":"write","path":"karst-programs/demo/Main.tsx","source":"',
    );
    const escaped = 'export function Card() { return <p title=\\"a\\\\b\\">\\uD83D\\uDE00';
    // The open write's request is owned and checked once, not per delta.
    const request = decoder.partialWrite!.request;
    let raw = "";
    for (const char of escaped) {
      raw += char;
      decoder.push(char);
      expect(decoder.partialWrite!.request).toBe(request);
      const prefix = decoder.partialWrite!.prefix;
      expect(escaped.startsWith(raw)).toBe(true);
      expect('export function Card() { return <p title="a\\b">😀'.startsWith(prefix)).toBe(true);
      expect(decoder.error).toBeNull();
    }
    expect(decoder.partialWrite).toMatchObject({
      kind: "write",
      target: program,
      destination: "write:0:karst-programs/demo/Main.tsx",
      prefix: 'export function Card() { return <p title="a\\b">😀',
    });
    expect(decoder.binding).toEqual({ target: program });
    decoder.push('</p>; }"}]}');
    expect(decoder.partialWrite).toBeNull();
    expect(decoder.error).toBeNull();
  });
  it("projects a project conversation's omitted target as the project and ends that preview on a late selector", () => {
    const head =
      '{"files":[{"kind":"write","path":"src/App.tsx","source":"export function App() { return <main>';
    const decoder = createSourceTargetIntentDecoderV1({
      toolName: "source_edit",
      partialComponentPreviews: true,
    });
    expect(decoder.push(head)).toBeNull();
    expect(decoder.partialWrite).toMatchObject({
      target: { kind: "project" },
      path: "src/App.tsx",
      prefix: "export function App() { return <main>",
    });
    expect(decoder.partialWrite!.basis).toBeUndefined();
    expect(decoder.binding).toEqual({ target: { kind: "project" } });
    for (const selector of [
      `"target":${JSON.stringify(program)}`,
      `"basis":${JSON.stringify(basis)}`,
    ]) {
      const late = createSourceTargetIntentDecoderV1({
        toolName: "source_edit",
        partialComponentPreviews: true,
      });
      late.push(head);
      expect(late.partialWrite).not.toBeNull();
      expect(late.push('</main>; }"}],' + selector + "}")).toBeNull();
      expect(late.error).toContain("arrived after its default was previewed");
      expect(late.binding).toBeNull();
    }
    // A late target naming the assumed default changes nothing: the preview goes on.
    const same = createSourceTargetIntentDecoderV1({
      toolName: "source_edit",
      partialComponentPreviews: true,
    });
    same.push(head);
    expect(same.push('</main>; }"}],"target":{"kind":"project"}}')).toMatchObject({
      target: { kind: "project" },
    });
    expect(same.error).toBeNull();
    expect(same.binding).toEqual({ target: { kind: "project" } });
  });
  it("keeps disabled projections on complete-source behavior", () => {
    for (const source of [
      '{"target":{"kind":"project"},"files":[{"kind":"write","path":"src/App.tsx","source":"export function App() { return <main>',
      '{"target":{"kind":"project"},"files":[{"kind":"replace","path":"src/App.tsx","replacements":[{"oldText":"old","newText":"new"},{"oldText":"old","newText":"export function App() { return <main>',
    ]) {
      const decoder = createSourceTargetIntentDecoderV1({
        toolName: "source_edit",
      });
      expect(decoder.push(source)).toBeNull();
      expect(decoder.partialWrite).toBeNull();
      expect(decoder.error).toBeNull();
    }
  });
  it("ends early projection if a basis follows a source prefix after binding the retained basis", () => {
    const decoder = createSourceTargetIntentDecoderV1({
      toolName: "source_edit",
      partialComponentPreviews: true,
    });
    decoder.push(
      '{"target":' +
        JSON.stringify(program) +
        ',"files":[{"kind":"write","path":"karst-programs/demo/Main.tsx","source":"export function Card() { return <p>',
    );
    expect(decoder.partialWrite).not.toBeNull();
    expect(decoder.push('</p>; }"}],"basis":' + JSON.stringify(basis) + "}")).toBeNull();
    expect(decoder.error).toContain("basis arrived");
  });
  it("rejects definite invalid source escapes and a late Source Edit mode after early binding", () => {
    const header =
      '{"target":' +
      JSON.stringify(program) +
      ',"files":[{"kind":"write","path":"karst-programs/demo/Main.tsx","source":"';
    const escaped = createSourceTargetIntentDecoderV1({
      toolName: "source_edit",
      partialComponentPreviews: true,
    });
    escaped.push(header + "export function Card() { return <p>\\q");
    expect(escaped.partialWrite).toBeNull();
    expect(escaped.error).toBe("invalid JSON source escape");
    const late = createSourceTargetIntentDecoderV1({
      toolName: "source_edit",
      partialComponentPreviews: true,
    });
    late.push(header + "export function Card() { return <p>");
    expect(late.partialWrite).not.toBeNull();
    late.push('</p>; }"}],"mode":"original"}');
    expect(late.error).toContain("mode arrived");
  });
  it("previews a project conversation's complete file operation before its arguments close", () => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "source_edit" });
    const member = JSON.stringify(files[0]);
    expect(decoder.push('{"files":[' + member.slice(0, -1))).toBeNull();
    expect(decoder.binding).toBeNull();
    const provisional = decoder.push("}")!;
    expect(provisional).toMatchObject({
      target: { kind: "project" },
      request: { files },
    });
    expect(provisional.basis).toBeUndefined();
    expect(decoder.binding).toEqual({ target: { kind: "project" } });
    expect(decoder.push("]}")).toBeNull();
    expect(decoder.error).toBeNull();
  });
  it("previews a program conversation's complete file operation before its arguments close, preserving exact escaped source", () => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
    const member = JSON.stringify(files[0]);
    expect(decoder.push('{"files":[' + member.slice(0, -1))).toBeNull();
    expect(decoder.binding).toBeNull();
    const provisional = decoder.push("}")!;
    // The omitted target is the conversation's program; the omitted basis is its retained one.
    expect(provisional).toMatchObject({ target: program, request: { files } });
    expect(provisional.basis).toBeUndefined();
    expect(decoder.binding).toEqual({ target: program });
    expect(decoder.push("]}")).toBeNull();
    expect(decoder.finish()).toBeNull();
    expect(decoder.error).toBeNull();
  });

  it("handles every character boundary with explicit selectors before the source", () => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "source_edit" });
    const source = JSON.stringify({ target: program, basis, files });
    // oxlint-disable-next-line typescript/no-misused-spread -- feeds the decoder one code point at a time
    const candidates = [...source].flatMap((char) => {
      const value = decoder.push(char);
      return value === null ? [] : [value];
    });
    expect(candidates.at(-1)).toMatchObject({
      target: program,
      basis,
      request: { files },
    });
    expect(candidates.every((value) => value.request.files !== undefined)).toBe(true);
    expect(decoder.error).toBeNull();
  });

  it("does not preview an overwrite until the complete source string and file member arrive", () => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
    expect(
      decoder.push(
        '{"files":[{"kind":"write","path":"karst-programs/demo/Main.tsx","source":"export const value =',
      ),
    ).toBeNull();
    expect(decoder.push(' 2;"')).toBeNull();
    expect(decoder.push("}")).toMatchObject({
      request: {
        files: [
          {
            kind: "write",
            path: "karst-programs/demo/Main.tsx",
            source: "export const value = 2;",
          },
        ],
      },
    });
    expect(decoder.push("]}")).toBeNull();
    expect(decoder.error).toBeNull();
  });

  it("passes the actual complete patch envelope to the ordinary adapter", () => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "apply_patch", ...scoped });
    const patch =
      "*** Begin Patch\n*** Add File: karst-programs/demo/Main.tsx\n+export const value = 1;\n*** End Patch";
    const request = JSON.stringify({ patch });
    expect(decoder.push(request.slice(0, -2))).toBeNull();
    const candidate = decoder.push('"')!;
    expect(candidate).toMatchObject({ request: { patch } });
    expect(candidate.adapter.parseRequest(candidate.request).ok).toBe(true);
    // The arguments closing change no preparation input: no second candidate.
    expect(decoder.push("}")).toBeNull();
  });

  it("carries apply_patch's declared renames outside the grammar, as its save owns them", () => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "apply_patch" });
    const patch = "*** Begin Patch\n*** Add File: src/a.ts\n+export const a = 1;\n*** End Patch";
    // The prefix before the renames close declares none.
    const first = decoder.push(JSON.stringify({ patch }).slice(0, -1))!;
    expect(decoder.renamesOpen).toBe(true);
    expect(first.renames).toBeUndefined();
    const second = decoder.push(
      ',"fieldRenames":[{"entity":"Task","from":"b","to":"a"},{"entity":"Note","from":"x","to":"y"}]',
    )!;
    expect(second.request).toEqual({ patch });
    // `entityRenames` may still arrive.
    expect(decoder.renamesOpen).toBe(true);
    const third = decoder.push(',"entityRenames":[{"from":"Old","to":"New"}]')!;
    expect(third.renames).toEqual([
      { kind: "entity", from: "Old", to: "New" },
      { kind: "field", entity: "Note", from: "x", to: "y" },
      { kind: "field", entity: "Task", from: "b", to: "a" },
    ]);
    expect(decoder.renamesOpen).toBe(false);
    expect(second.renames).toHaveLength(2);
    // Renames are no preparation input: each closing yields a candidate of the patch's own key.
    expect(second.key).toEqual(first.key);
    expect(third.key).toEqual(first.key);
    // A closing with unchanged renames yields nothing.
    expect(decoder.push(',"metadata":{}}')).toBeNull();
    // Arguments that close without the renames close them too.
    const closing = createSourceTargetIntentDecoderV1({ toolName: "apply_patch" });
    expect(closing.push(JSON.stringify({ patch }).slice(0, -1))).not.toBeNull();
    expect(closing.push("}")).toBeNull();
    expect(closing.renamesOpen).toBe(false);
    // Renames the save would refuse yield no candidate; source_edit takes none.
    const malformed = createSourceTargetIntentDecoderV1({ toolName: "apply_patch" });
    expect(malformed.push(JSON.stringify({ patch, fieldRenames: [] }))).toBeNull();
    const edit = createSourceTargetIntentDecoderV1({ toolName: "source_edit" });
    expect(edit.push('{"fieldRenames":')).toBeNull();
    expect(edit.error).toBe("source argument has an unsupported field");
  });

  it.each([
    '{"files":[],"files":[]}',
    '{"files":[{"kind":"write","kind":"delete","path":"x"}]}',
    '{"files":[],"unexpected":true}',
    '{"files":[],}',
    '{"files":[]}}',
    '{"files":[}',
  ])("abandons malformed JSON without preparing another candidate: %s", (source) => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
    expect(decoder.push(source)).toBeNull();
    expect(decoder.error).not.toBeNull();
    expect(decoder.push("}")).toBeNull();
  });

  it.each([
    ["source_edit", '"files":[' + JSON.stringify(files[0])],
    [
      "apply_patch",
      '"patch":"*** Begin Patch\\n*** Delete File: karst-programs/demo/Main.tsx\\n*** End Patch\\n"',
    ],
  ] as const)("a %s dryRun sent first yields no candidate at all", (toolName, source) => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName, ...scoped });
    expect(decoder.push('{"dryRun":true,')).toBeNull();
    expect(decoder.error).not.toBeNull();
    expect(decoder.binding).toBeNull();
    expect(decoder.push(source)).toBeNull();
    expect(decoder.partialWrite).toBeNull();
    expect(decoder.finish()).toBeNull();
  });

  it.each([
    ["first", '{"dryRun":false,"files":[' + JSON.stringify(files[0]) + "]", "}"],
    ["last", '{"files":[' + JSON.stringify(files[0]) + "]", ',"dryRun":false}'],
  ])(
    "dryRun false sent %s leaves the source_edit candidate as it is without it",
    (_, head, tail) => {
      const plain = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
      const decoder = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
      const expected = plain.push('{"files":[' + JSON.stringify(files[0]) + "]");
      expect(expected).not.toBeNull();
      const preview = decoder.push(head);
      expect(preview).toMatchObject({ request: expected!.request });
      expect(preview!.request).not.toHaveProperty("dryRun");
      expect(decoder.error).toBeNull();
      expect(decoder.push(tail)).toBeNull();
      expect(decoder.finish()).toBeNull();
      expect(decoder.error).toBeNull();
      expect(decoder.binding).toEqual({ target: scoped.defaultTarget });
    },
  );

  it.each([
    ["first", '{"dryRun":false,"patch":' + JSON.stringify(PATCH) + "}"],
    ["last", '{"patch":' + JSON.stringify(PATCH) + ',"dryRun":false}'],
  ])("dryRun false sent %s leaves the apply_patch request without it", (_, whole) => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "apply_patch", ...scoped });
    const intent = decoder.push(whole);
    expect(intent).toMatchObject({ request: { patch: PATCH } });
    expect(intent!.request).not.toHaveProperty("dryRun");
    expect(decoder.error).toBeNull();
  });

  it.each(['"true"', "1", "null", "{}"])(
    "a dryRun of %s ends the candidate, as the tool refuses it",
    (value) => {
      const decoder = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
      expect(decoder.push(`{"dryRun":${value},`)).toBeNull();
      expect(decoder.error).not.toBeNull();
    },
  );

  it("a second dryRun cannot turn an ordinary write's preview into a dry run", () => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
    expect(decoder.push('{"dryRun":false,"dryRun":true,')).toBeNull();
    expect(decoder.error).toBe("duplicate JSON member");
  });

  it("a dryRun false streamed before the source keeps a partial component write", () => {
    const decoder = createSourceTargetIntentDecoderV1({
      toolName: "source_edit",
      partialComponentPreviews: true,
      ...scoped,
    });
    decoder.push(
      '{"dryRun":false,"files":[{"kind":"write","path":"karst-programs/demo/Main.tsx","source":"export',
    );
    expect(decoder.partialWrite).toMatchObject({ prefix: "export" });
    expect(decoder.partialWrite!.request).not.toHaveProperty("dryRun");
  });

  it("a dryRun sent after the source ends the candidate it had already yielded", () => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
    expect(decoder.push('{"files":[' + JSON.stringify(files[0]))).not.toBeNull();
    expect(decoder.error).toBeNull();
    expect(decoder.push('],"dryRun":true}')).toBeNull();
    expect(decoder.error).not.toBeNull();
    expect(decoder.binding).toBeNull();
    expect(decoder.finish()).toBeNull();
  });

  it("binds a program conversation's header selectors, ends a preview whose selector arrives after its default, and reports truncated bytes", () => {
    const other = { kind: "program" as const, programId: "form" };
    const header = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
    expect(header.push(`{"target":${JSON.stringify(other)},"files":[`)).toBeNull();
    expect(header.binding).toEqual({ target: other });
    expect(header.push(JSON.stringify(files[0]))).toMatchObject({
      target: other,
      request: { files },
    });
    // A previewed default cannot be overridden later: the preview ends, the call itself still runs.
    for (const selector of [
      `"target":${JSON.stringify(other)}`,
      `"basis":${JSON.stringify(basis)}`,
    ]) {
      const late = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
      expect(late.push('{"files":[' + JSON.stringify(files[0]) + "]")).toMatchObject({
        target: program,
      });
      expect(late.push("," + selector + "}")).toBeNull();
      expect(late.error).toContain("arrived after its default was previewed");
      expect(late.binding).toBeNull();
    }
    // A basis whose key arrives with the completed member, before any candidate assumed it, is
    // still checked once its value closes: the preview used the retained basis meanwhile.
    const split = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
    expect(
      split.push('{"files":[' + JSON.stringify(files[0]) + '],"basis":{"kind":"program"'),
    ).toMatchObject({ target: program });
    expect(split.push(',"intent":"create","head":null}}')).toBeNull();
    expect(split.error).toContain("basis arrived after its default was previewed");
    const truncated = createSourceTargetIntentDecoderV1({ toolName: "source_edit", ...scoped });
    expect(truncated.push('{"files":[' + JSON.stringify(files[0]))).not.toBeNull();
    expect(truncated.finish()).toBeNull();
    expect(truncated.error).toContain("truncated");
  });
});

interface ReplayCall {
  readonly files: readonly [
    {
      readonly path: string;
      readonly replacements: readonly {
        readonly oldText: string;
        readonly newText: string;
      }[];
    },
  ];
}
/** The replay's gallery (one replacement) and profile-cards (three) `source_edit` arguments. */
const replay = JSON.parse(
  readFileSync(
    new URL("./fixtures/partial-component-preview/replay-replace-calls.json", import.meta.url),
    "utf8",
  ),
) as { readonly gallery: ReplayCall; readonly profiles: ReplayCall };
/** A call's argument text; `escaped` sends every `<` as `<`, so chunks split escapes. */
const argumentText = (call: object, escaped: boolean): string =>
  escaped ? JSON.stringify(call).replaceAll("<", "\\u003c") : JSON.stringify(call);
/** Pushes `text` in `size`-character chunks, also cut at `cuts`; each push's candidate and partial. */
function streamSource(
  text: string,
  size: number,
  cuts: readonly number[] = [],
  partialComponentPreviews = true,
  toolName: "source_edit" | "apply_patch" = "source_edit",
) {
  const decoder = createSourceTargetIntentDecoderV1({ toolName, partialComponentPreviews });
  const chunks = Array.from({ length: Math.ceil(text.length / size) }, (_, index) =>
    Math.min((index + 1) * size, text.length),
  );
  let from = 0;
  const pushes = [...new Set([...chunks, ...cuts])]
    .sort((a, b) => a - b)
    .map((end) => {
      const candidate = decoder.push(text.slice(from, end));
      from = end;
      return { end, candidate, partial: decoder.partialWrite };
    });
  return { decoder, pushes };
}
/** The offset of each replacement's last character (`}`, or `newText`'s closing quote) in `text`. */
const replacementEnds = (
  text: string,
  replacements: ReplayCall["files"][0]["replacements"],
  escaped: boolean,
  of: "entry" | "newText",
): number[] => {
  let from = 0;
  return replacements.map((replacement) => {
    const value = argumentText(
      of === "entry" ? replacement : { newText: replacement.newText },
      escaped,
    );
    const member = of === "entry" ? value : value.slice(1, -1);
    from = text.indexOf(member, from) + member.length;
    return from - 1;
  });
};

describe("streamed source_edit replacements", () => {
  it("yields a candidate as each replacement of the open entry closes, holding the closed ones only", () => {
    const { path, replacements } = replay.profiles.files[0];
    for (const escaped of [false, true]) {
      const text = argumentText(replay.profiles, escaped);
      const ends = replacementEnds(text, replacements, escaped, "entry");
      const { decoder, pushes } = streamSource(text, 7);
      let closed = 0;
      for (const { end, candidate } of pushes) {
        const now = ends.filter((at) => at < end).length;
        if (now === closed) expect(candidate, `cut at ${end}`).toBeNull();
        else {
          // The entry closing changes no preparation input: its candidate is the last one's.
          expect(candidate?.request, `cut at ${end}`).toEqual(
            SOURCE_EDIT_ADAPTER_V2.ownRequest({
              files: [
                {
                  kind: "replace",
                  path,
                  replacements: replacements.slice(0, now),
                },
              ],
            }),
          );
          closed = now;
        }
      }
      expect(closed).toBe(3);
      expect(decoder.finish()).toBeNull();
      expect(decoder.error).toBeNull();
    }
    // Without partial previews only the closed entry yields.
    const plain = streamSource(argumentText(replay.profiles, false), 7, [], false);
    expect(plain.pushes.filter(({ candidate }) => candidate !== null)).toHaveLength(1);
    expect(plain.pushes.every(({ partial }) => partial === null)).toBe(true);
  });

  it("yields nothing for an open entry whose replacements follow anything but its kind and path", () => {
    const { path, replacements } = replay.profiles.files[0];
    const call = { files: [{ kind: "replace", replacements, path }] };
    const { pushes } = streamSource(JSON.stringify(call), 7);
    expect(
      pushes.flatMap(({ candidate }) => (candidate === null ? [] : [candidate.request])),
    ).toEqual([SOURCE_EDIT_ADAPTER_V2.ownRequest(call)]);
    expect(pushes.every(({ partial }) => partial === null)).toBe(true);
    // Only kind and path may precede the replacements: an entry the adapter refuses yields nothing.
    const extra = { files: [{ kind: "replace", extra: 1, replacements, path }] };
    const refused = streamSource(JSON.stringify(extra), 1);
    expect(refused.pushes.every(({ candidate }) => candidate === null)).toBe(true);
  });

  it.each(["gallery", "profiles"] as const)(
    "streams each open newText of the %s replay as a replace partial, decoded exactly",
    (name) => {
      const call = replay[name];
      const { path, replacements } = call.files[0];
      for (const escaped of [false, true]) {
        const text = argumentText(call, escaped);
        // A cut just before each newText's closing quote shows the whole newText.
        const quotes = replacementEnds(text, replacements, escaped, "newText");
        const { decoder, pushes } = streamSource(text, 7, quotes);
        const requests = new Map<string, unknown>();
        const shown = new Map<string, string>();
        for (const { partial } of pushes) {
          if (partial === null) continue;
          if (partial.kind !== "replace") throw new Error(`a ${partial.kind} partial`);
          const index = Number(partial.destination.split(":").at(-1));
          const replacement = replacements[index]!;
          expect(partial).toMatchObject({
            target: { kind: "project" },
            path,
            mode: "ordered",
            oldText: replacement.oldText,
            closed: replacements.slice(0, index),
            destination: `replace:0:${path}:${index}`,
          });
          expect(partial.basis).toBeUndefined();
          expect(replacement.newText.startsWith(partial.prefix)).toBe(true);
          expect(partial.prefix.length).toBeGreaterThanOrEqual(
            shown.get(partial.destination)?.length ?? 0,
          );
          shown.set(partial.destination, partial.prefix);
          // Owned and checked once per open newText.
          if (requests.has(partial.destination))
            expect(partial.request).toBe(requests.get(partial.destination));
          requests.set(partial.destination, partial.request);
          expect(partial.request).toEqual({
            files: [{ kind: "write", path, source: "" }],
          });
        }
        expect(Object.fromEntries(shown)).toEqual(
          Object.fromEntries(
            replacements.map(({ newText }, index) => [`replace:0:${path}:${index}`, newText]),
          ),
        );
        expect(decoder.error).toBeNull();
      }
    },
  );

  it("carries a received mode and the closed entries, and assumes ordered until mode arrives", () => {
    const write = {
      kind: "write",
      path: "src/a.ts",
      source: "export const a = 1;\n",
    };
    const head = (mode: string) =>
      `{${mode}"files":[${JSON.stringify(write)},{"kind":"replace","path":"src/b.tsx","replacements":[{"oldText":"<p>","newText":"<p>Hi`;
    const original = createSourceTargetIntentDecoderV1({
      toolName: "source_edit",
      partialComponentPreviews: true,
    });
    original.push(head('"mode":"original",'));
    expect(original.partialWrite).toEqual({
      kind: "replace",
      target: { kind: "project" },
      path: "src/b.tsx",
      mode: "original",
      closed: [],
      oldText: "<p>",
      prefix: "<p>Hi",
      destination: "replace:1:src/b.tsx:0",
      request: {
        mode: "original",
        files: [write, { kind: "write", path: "src/b.tsx", source: "" }],
      },
    });
    const late = createSourceTargetIntentDecoderV1({
      toolName: "source_edit",
      partialComponentPreviews: true,
    });
    late.push(head(""));
    expect(late.partialWrite).toMatchObject({
      kind: "replace",
      mode: "ordered",
    });
    late.push('"}]}],"mode":"original"}');
    expect(late.error).toContain("mode arrived");
  });

  const entry = (replacements: string) =>
    `{"kind":"replace","path":"src/b.tsx","replacements":[${replacements}`;
  it.each([
    ["replaceAll precedes newText", entry('{"oldText":"<p>","replaceAll":true,"newText":"<p>Hi')],
    [
      "expectedMatches precedes newText",
      entry('{"oldText":"<p>","expectedMatches":2,"newText":"<p>Hi'),
    ],
    ["oldText is still open", entry('{"oldText":"<p>Hi')],
    ["newText precedes oldText", entry('{"newText":"<p>Hi')],
    [
      "the adapter refuses the request",
      '{"kind":"replace","path":"../b.tsx","replacements":[{"oldText":"<p>","newText":"<p>Hi',
    ],
    // `closed` holds only plain replacements: a splice applies them as exact single matches.
    [
      "a closed replacement holds another member",
      entry('{"oldText":"a","newText":"b","replaceAll":"yes"},{"oldText":"<p>","newText":"<p>Hi'),
    ],
    [
      "a closed replacement's oldText is empty",
      entry('{"oldText":"","newText":"b"},{"oldText":"<p>","newText":"<p>Hi'),
    ],
    // An earlier entry of the call replaced the same path: `closed` lists only this entry's
    // replacements, so a splice on the saved file would miss the earlier edits. The adapter refuses
    // the check request (an entry and a write of one path), which keeps that splice out.
    [
      "an earlier entry replaced the same path",
      entry('{"oldText":"a","newText":"b"}]},') + entry('{"oldText":"<p>","newText":"<p>Hi'),
    ],
  ])("streams no replace partial when %s", (_, files) => {
    const decoder = createSourceTargetIntentDecoderV1({
      toolName: "source_edit",
      partialComponentPreviews: true,
    });
    decoder.push(`{"files":[${files}`);
    expect(decoder.partialWrite).toBeNull();
    expect(decoder.error).toBeNull();
  });

  it("a late mode after closed-replacement candidates only yields as it did before them", () => {
    const text = argumentText(replay.profiles, false).slice(0, -1) + ',"mode":"original"}';
    // No open newText is read, so nothing assumed the mode.
    const run = (partialComponentPreviews: boolean) => {
      const decoder = createSourceTargetIntentDecoderV1({
        toolName: "source_edit",
        partialComponentPreviews,
      });
      const requests: unknown[] = [];
      for (let at = 0; at < text.length; at += 7) {
        const candidate = decoder.push(text.slice(at, at + 7));
        if (candidate !== null) requests.push(candidate.request);
      }
      expect(decoder.finish()).toBeNull();
      expect(decoder.error).toBeNull();
      return requests;
    };
    const before = run(false);
    const after = run(true);
    expect(before).toHaveLength(2);
    expect(after).toHaveLength(4);
    expect(after.at(-1)).toEqual(before.at(-1));
    expect(after.at(-1)).toMatchObject({ mode: "original" });
  });
});

const PATCH_HEAD = "*** Begin Patch\n";
const PATCH_END = "*** End Patch\n";
const patchLines = (text: string, marker: string): string =>
  text
    .split("\n")
    .map((line) => `${marker}${line}\n`)
    .join("");
/** A replay call as one Update File section: per replacement, a hunk removing its oldText's lines and adding its newText's. */
const patchOf = (call: ReplayCall) => {
  const { path, replacements } = call.files[0];
  const head = `${PATCH_HEAD}*** Update File: ${path}\n`;
  const hunks = replacements.map(
    ({ oldText, newText }) => `@@\n${patchLines(oldText, "-")}${patchLines(newText, "+")}`,
  );
  return { path, replacements, head, hunks, patch: `${head}${hunks.join("")}${PATCH_END}` };
};
/** The offset just after `prefix` of a patch in `argumentText({ patch }, escaped)`. */
const patchOffset = (prefix: string, escaped: boolean): number =>
  argumentText({ patch: prefix }, escaped).length - 2;

describe("streamed apply_patch envelopes", () => {
  it.each(["gallery", "profiles"] as const)(
    "yields a candidate as each hunk of the %s replay's patch closes, the patch cut there",
    (name) => {
      const { head, hunks, patch } = patchOf(replay[name]);
      const through = (count: number) => `${head}${hunks.slice(0, count).join("")}`;
      for (const escaped of [false, true]) {
        const { decoder, pushes } = streamSource(
          argumentText({ patch }, escaped),
          7,
          [],
          true,
          "apply_patch",
        );
        const yielded = pushes.filter(({ candidate }) => candidate !== null);
        // The last one's patch is the whole one: the arguments closing yield no other.
        expect(yielded.map(({ candidate }) => candidate!.request)).toEqual(
          hunks.map((_, index) =>
            PATCH_SOURCE_ADAPTER_V3.ownRequest({ patch: `${through(index + 1)}${PATCH_END}` }),
          ),
        );
        expect(
          yielded.every(({ candidate }) => candidate!.adapter === PATCH_SOURCE_ADAPTER_V3),
        ).toBe(true);
        // A hunk closes once the next @@ line, or the End Patch line, is received whole.
        const closes = hunks.map((_, index) =>
          patchOffset(
            `${through(index + 1)}${index + 1 < hunks.length ? "@@\n" : PATCH_END}`,
            escaped,
          ),
        );
        expect(yielded.map(({ end }) => end)).toEqual(
          closes.map((at) => pushes.find(({ end }) => end >= at)!.end),
        );
        expect(decoder.finish()).toBeNull();
        expect(decoder.error).toBeNull();
      }
      // Without partial previews only the closed patch yields, and nothing streams.
      const plain = streamSource(argumentText({ patch }, false), 7, [], false, "apply_patch");
      expect(
        plain.pushes.flatMap(({ candidate }) => (candidate === null ? [] : [candidate.request])),
      ).toEqual([{ patch }]);
      expect(plain.pushes.every(({ partial }) => partial === null)).toBe(true);
    },
  );

  it.each(["gallery", "profiles"] as const)(
    "streams each hunk's first added run of the %s replay's patch as a replace partial, decoded exactly",
    (name) => {
      const { path, replacements, head, hunks, patch } = patchOf(replay[name]);
      for (const escaped of [false, true]) {
        // A cut just after each hunk's last added line shows its whole run.
        const cuts = hunks.map((_, index) =>
          patchOffset(`${head}${hunks.slice(0, index + 1).join("")}`, escaped),
        );
        const { decoder, pushes } = streamSource(
          argumentText({ patch }, escaped),
          7,
          cuts,
          true,
          "apply_patch",
        );
        const shown = new Map<string, string>();
        const requests = new Map<string, unknown>();
        for (const { partial } of pushes) {
          if (partial === null) continue;
          if (partial.kind !== "replace") throw new Error(`a ${partial.kind} partial`);
          const index = Number(partial.destination.split(":")[1]);
          const { oldText, newText } = replacements[index]!;
          expect(partial).toMatchObject({
            target: { kind: "project" },
            path,
            mode: "ordered",
            oldText: `${oldText}\n`,
            closed: replacements.slice(0, index).map((closed) => ({
              oldText: `${closed.oldText}\n`,
              newText: `${closed.newText}\n`,
            })),
            destination: `patch:${index}:${path}:0`,
            request: { files: [{ kind: "write", path, source: "" }] },
          });
          // The old side, then the run so far: removals land when the hunk closes.
          expect(partial.prefix.startsWith(`${oldText}\n`)).toBe(true);
          expect(`${oldText}\n${newText}\n`.startsWith(partial.prefix)).toBe(true);
          expect(partial.prefix.length).toBeGreaterThanOrEqual(
            shown.get(partial.destination)?.length ?? 0,
          );
          shown.set(partial.destination, partial.prefix);
          if (requests.has(partial.destination))
            expect(partial.request).toBe(requests.get(partial.destination));
          requests.set(partial.destination, partial.request);
        }
        expect(Object.fromEntries(shown)).toEqual(
          Object.fromEntries(
            replacements.map(({ oldText, newText }, index) => [
              `patch:${index}:${path}:0`,
              `${oldText}\n${newText}\n`,
            ]),
          ),
        );
        expect(decoder.error).toBeNull();
      }
    },
  );

  it("streams an Add File body as a write partial, decoded exactly", () => {
    const { newText } = replay.gallery.files[0].replacements[0];
    const path = "src/routes/gallery.tsx";
    const body = `${PATCH_HEAD}*** Add File: ${path}\n${patchLines(newText, "+")}`;
    const patch = `${body}${PATCH_END}`;
    for (const escaped of [false, true]) {
      const { decoder, pushes } = streamSource(
        argumentText({ patch }, escaped),
        5,
        [patchOffset(body, escaped)],
        true,
        "apply_patch",
      );
      let shown = "";
      let request: unknown;
      for (const { partial } of pushes) {
        if (partial === null) continue;
        expect(partial).toMatchObject({
          kind: "write",
          target: { kind: "project" },
          path,
          destination: `patch-add:0:${path}`,
          request: { files: [{ kind: "write", path, source: "" }] },
        });
        expect(`${newText}\n`.startsWith(partial.prefix)).toBe(true);
        expect(partial.prefix.length).toBeGreaterThanOrEqual(shown.length);
        shown = partial.prefix;
        if (request !== undefined) expect(partial.request).toBe(request);
        request = partial.request;
      }
      expect(shown).toBe(`${newText}\n`);
      // The section closes with the End Patch line: its one candidate is the whole patch.
      expect(
        pushes.flatMap(({ candidate }) => (candidate === null ? [] : [candidate.request])),
      ).toEqual([{ patch }]);
      expect(decoder.error).toBeNull();
    }
  });

  it.each([" </main>", "-<main>"])(
    "carries the mode and earlier closed sections as source_edit entries, and ends the first run at %j",
    (next) => {
      const decoder = createSourceTargetIntentDecoderV1({
        toolName: "apply_patch",
        partialComponentPreviews: true,
      });
      const sections = `${PATCH_HEAD}*** Mode: original\n*** Add File: src/a.ts\n+export const a = 1;\n*** Delete File: src/old.ts\n`;
      const update = "*** Update File: src/b.tsx\n@@\n <p>\n-x\n+y\n";
      const text = JSON.stringify({ patch: `${sections}${update}@@\n <main>\n+<h1>Hi` });
      const yielded = text
        .slice(0, -2)
        .split("")
        .flatMap((char) => decoder.push(char) ?? []);
      // The Add and Delete sections close together, then the first hunk.
      expect(yielded.map(({ request }) => request.patch)).toEqual([
        `${sections}${PATCH_END}`,
        `${sections}${update}${PATCH_END}`,
      ]);
      expect(decoder.partialWrite).toEqual({
        kind: "replace",
        target: { kind: "project" },
        path: "src/b.tsx",
        mode: "original",
        closed: [{ oldText: "<p>\nx\n", newText: "<p>\ny\n" }],
        oldText: "<main>\n",
        prefix: "<main>\n<h1>Hi",
        destination: "patch:1:src/b.tsx:0",
        request: {
          mode: "original",
          files: [
            { kind: "write", path: "src/a.ts", source: "export const a = 1;\n" },
            { kind: "delete", path: "src/old.ts" },
            { kind: "write", path: "src/b.tsx", source: "" },
          ],
        },
      });
      decoder.push("\\n");
      expect(decoder.partialWrite).toMatchObject({ prefix: "<main>\n<h1>Hi\n" });
      // A context or removed line ends the first run; a later run paints when its hunk closes.
      decoder.push(next[0]!);
      expect(decoder.partialWrite).toBeNull();
      decoder.push(`${next.slice(1)}\\n+<footer>`);
      expect(decoder.partialWrite).toBeNull();
      expect(decoder.push(`\\n${JSON.stringify(PATCH_END).slice(1)}}`)).toMatchObject({
        request: {
          patch: `${sections}${update}@@\n <main>\n+<h1>Hi\n${next}\n+<footer>\n${PATCH_END}`,
        },
      });
      expect(decoder.error).toBeNull();
    },
  );

  it.each([
    ["the hunk's old side is empty", "*** Update File: src/b.tsx\n@@\n+<h1>Hi", null],
    [
      "an earlier hunk of the file has an @@ context line",
      "*** Update File: src/b.tsx\n@@ export function B\n <p>\n+y\n@@\n <main>\n+<h1>Hi",
      "*** Update File: src/b.tsx\n@@ export function B\n <p>\n+y\n",
    ],
    [
      "an earlier hunk of the file has no old side",
      "*** Update File: src/b.tsx\n@@\n+y\n@@\n <main>\n+<h1>Hi",
      "*** Update File: src/b.tsx\n@@\n+y\n",
    ],
    [
      "an earlier hunk of the file ends at End of File",
      "*** Update File: src/b.tsx\n@@\n <p>\n+y\n*** End of File\n@@\n <main>\n+<h1>Hi",
      "*** Update File: src/b.tsx\n@@\n <p>\n+y\n*** End of File\n",
    ],
    [
      "the section moves its file",
      "*** Update File: src/b.tsx\n*** Move to: src/c.tsx\n@@\n <main>\n+<h1>Hi",
      null,
    ],
    [
      "an earlier section moved its file",
      "*** Update File: src/a.tsx\n*** Move to: src/c.tsx\n@@\n <p>\n+y\n*** Update File: src/b.tsx\n@@\n <main>\n+<h1>Hi",
      "*** Update File: src/a.tsx\n*** Move to: src/c.tsx\n@@\n <p>\n+y\n",
    ],
    [
      "an earlier section has an @@ context line",
      "*** Update File: src/a.tsx\n@@ export function A\n <p>\n+y\n*** Add File: src/d.ts\n+export const d = 1;",
      "*** Update File: src/a.tsx\n@@ export function A\n <p>\n+y\n",
    ],
    // The source_edit adapter refuses an entry and a write of one path, as for source_edit.
    [
      "an earlier section changed the same path",
      "*** Update File: src/b.tsx\n@@\n <p>\n+y\n*** Update File: src/b.tsx\n@@\n <main>\n+<h1>Hi",
      "*** Update File: src/b.tsx\n@@\n <p>\n+y\n",
    ],
    ["the adapter refuses the request", "*** Add File: ../a.ts\n+export", null],
    ["an Add File line lacks its + marker", "*** Add File: src/a.ts\n+x\ny\n+export", null],
  ])("streams no patch partial when %s; closed sections still yield", (_, body, closed) => {
    const decoder = createSourceTargetIntentDecoderV1({
      toolName: "apply_patch",
      partialComponentPreviews: true,
    });
    const candidate = decoder.push(JSON.stringify({ patch: `${PATCH_HEAD}${body}` }).slice(0, -2));
    expect(decoder.partialWrite).toBeNull();
    expect(candidate?.request ?? null).toEqual(
      closed === null ? null : { patch: `${PATCH_HEAD}${closed}${PATCH_END}` },
    );
    expect(decoder.error).toBeNull();
    // Nothing streams before the envelope's begin marker.
    const bare = createSourceTargetIntentDecoderV1({
      toolName: "apply_patch",
      partialComponentPreviews: true,
    });
    bare.push(JSON.stringify({ patch: "*** Add File: src/a.ts\n+export" }).slice(0, -2));
    expect(bare.partialWrite).toBeNull();
  });

  it.each([
    [" *** Add File: src/x.ts", "*** Add File: src/x.ts\n"],
    [" *** End Patch", "*** End Patch\n"],
  ])("reads %j in a hunk as a context line, as the envelope does", (line, old) => {
    const decoder = createSourceTargetIntentDecoderV1({
      toolName: "apply_patch",
      partialComponentPreviews: true,
    });
    const body = `*** Update File: src/b.tsx\n@@\n <main>\n${line}\n+<h1>Hi`;
    expect(decoder.push(JSON.stringify({ patch: `${PATCH_HEAD}${body}` }).slice(0, -2))).toBeNull();
    expect(decoder.partialWrite).toMatchObject({
      kind: "replace",
      oldText: `<main>\n${old}`,
      prefix: `<main>\n${old}<h1>Hi`,
    });
  });

  it.each([
    ["leading blank lines", "\n \n", ""],
    ["a heredoc wrapper", "<<'EOF'\n", "EOF\n"],
  ])("streams an envelope after %s, as the envelope reads it", (_, lead, trail) => {
    const decoder = createSourceTargetIntentDecoderV1({
      toolName: "apply_patch",
      partialComponentPreviews: true,
    });
    const closed = `${lead}${PATCH_HEAD}*** Update File: src/b.tsx\n@@\n <p>\n+y\n`;
    const candidate = decoder.push(
      JSON.stringify({ patch: `${closed}@@\n <main>\n+<h1>Hi` }).slice(0, -2),
    );
    // The adapter parses the closed hunk's patch, wrapper and all.
    expect(candidate?.request).toEqual({ patch: `${closed}${PATCH_END}${trail}` });
    expect(decoder.partialWrite).toMatchObject({ oldText: "<main>\n", prefix: "<main>\n<h1>Hi" });
  });

  it("carries renames sent before the patch on its closed-hunk candidates, never into a partial's request", () => {
    const decoder = createSourceTargetIntentDecoderV1({
      toolName: "apply_patch",
      partialComponentPreviews: true,
    });
    const closed = `${PATCH_HEAD}*** Update File: src/b.tsx\n@@\n <p>\n+y\n`;
    expect(
      decoder.push('{"fieldRenames":[{"entity":"Task","from":"b","to":"a"}],"patch":'),
    ).toBeNull();
    const candidate = decoder.push(JSON.stringify(`${closed}@@\n <main>\n+<h1>Hi`).slice(0, -1));
    expect(candidate).toMatchObject({
      request: { patch: `${closed}${PATCH_END}` },
      renames: [{ kind: "field", entity: "Task", from: "b", to: "a" }],
    });
    expect(decoder.renamesOpen).toBe(true);
    expect(decoder.partialWrite!.request).toEqual({
      files: [{ kind: "write", path: "src/b.tsx", source: "" }],
    });
  });
});

const tasks = {
  kind: "collection.create",
  name: "task",
  fields: [{ name: "title", type: "text", required: true }],
  path: "src/tasks.ts",
};
/** Names the first entry by ref and nests objects and arrays in its fields. */
const list = {
  kind: "instance.create",
  template: { library: "RecordList" },
  fills: { collection: { ref: 0 }, titleField: { kind: "field-path", path: ["title"] } },
  placement: { kind: "new-module", path: "src/task-list.tsx" },
};
/** Its text holds braces, brackets, an escaped quote and backslash, and `MARK`, sent as `}`. */
const heading = {
  kind: "jsx.content.set",
  target: "an-element-address",
  content: { kind: "text", text: 'Say "}]" {[ \\ MARK' },
};
const entries = [tasks, list, heading];

/** A call's argument text and the offset of each entry's closing brace. */
function callText(
  operations: readonly unknown[],
  options: { readonly head?: string; readonly tail?: string; readonly spaced?: boolean } = {},
): { readonly text: string; readonly ends: readonly number[] } {
  const spaced = options.spaced === true;
  let text = (options.head ?? "{") + (spaced ? '"operations": [\n  ' : '"operations":[');
  const ends: number[] = [];
  operations.forEach((entry, index) => {
    if (index > 0) text += spaced ? ",\n  " : ",";
    text += JSON.stringify(entry, null, spaced ? 1 : undefined).replace("MARK", "\\u007d");
    ends.push(text.length - 1);
  });
  return { text: text + (spaced ? "\n]" : "]") + (options.tail ?? "") + "}", ends };
}
const owned = (operations: readonly unknown[]) =>
  ownApplicationWriteRequestV1({ operations }, { routable: true });
/** `entries` as the decoder receives them: `MARK` decoded to `}`. */
const decoded = (JSON.parse(callText(entries).text) as { operations: unknown[] }).operations;
const decodedEntry = (entry: object): unknown =>
  JSON.parse(JSON.stringify(entry).replace("MARK", "\\u007d"));

/** Pushes `text` cut at `cuts`; returns the decoder and each push's end and candidate. */
function feed(
  text: string,
  cuts: readonly number[],
  input: Parameters<typeof createApplicationWriteIntentDecoderV1>[0] = {},
) {
  const decoder = createApplicationWriteIntentDecoderV1(input);
  const pushes: {
    end: number;
    candidate: ApplicationWriteIntentV1 | null;
    error: string | null;
  }[] = [];
  let from = 0;
  for (const end of [...cuts, text.length]) {
    const candidate = decoder.push(text.slice(from, end));
    pushes.push({ end, candidate, error: decoder.error });
    from = end;
  }
  return { decoder, pushes };
}

/**
 * A push yields the prefix of every closed entry exactly when it closes another one, except while
 * a top-level value named in `wait` (`[name, value]`: its name's and its value's last offsets) is
 * arriving.
 */
function expectPrefixes(
  call: { readonly text: string; readonly ends: readonly number[] },
  cuts: readonly number[],
  wait?: readonly [number, number],
): void {
  const operations = (JSON.parse(call.text) as { operations: unknown[] }).operations;
  const { decoder, pushes } = feed(call.text, cuts);
  let closed = 0;
  for (const { end, candidate } of pushes) {
    const now = call.ends.filter((at) => at < end).length;
    if (now === closed || (wait !== undefined && end > wait[0] && end <= wait[1]))
      expect(candidate, `cut at ${end}`).toBeNull();
    else {
      expect(candidate?.applicationWrite, `cut at ${end}`).toEqual(owned(operations.slice(0, now)));
      closed = now;
    }
  }
  expect(decoder.error).toBeNull();
  expect(decoder.finish()).toBeNull();
  expect(decoder.error).toBeNull();
}

describe("application_write argument prefixes", () => {
  it("yields a candidate exactly as each entry closes, one character at a time", () => {
    const call = callText(entries);
    expect((JSON.parse(call.text) as { operations: typeof entries }).operations[2]).toEqual({
      ...heading,
      content: { kind: "text", text: 'Say "}]" {[ \\ }' },
    });
    expectPrefixes(
      call,
      Array.from({ length: call.text.length - 1 }, (_, index) => index + 1),
    );
  });

  it("yields the same prefixes when cut at every byte, inside strings, escapes and nested values", () => {
    for (const spaced of [false, true]) {
      const call = callText(entries, { spaced });
      for (let cut = 0; cut <= call.text.length; cut += 1) expectPrefixes(call, [cut]);
      // Three chunks: the first two entries may close in one push, which yields both at once.
      for (let first = 0; first < call.text.length; first += 7)
        for (let second = first; second <= call.text.length; second += 11)
          expectPrefixes(call, [first, second]);
    }
  });

  it("carries selectors sent before the entries and binds them before any entry closes", () => {
    const call = callText(entries, {
      head: `{"target":${JSON.stringify(program)},"basis":${JSON.stringify(basis)},`,
    });
    const decoder = createApplicationWriteIntentDecoderV1({});
    expect(decoder.push(call.text.slice(0, call.ends[0]!))).toBeNull();
    expect(decoder.binding).toEqual({ target: program, basis });
    expect(decoder.push(call.text.slice(call.ends[0]!))).toEqual({
      target: program,
      basis,
      applicationWrite: owned(decoded),
      key: applicationCallInputKeyV1(owned(decoded).operations),
    });
  });

  it("assumes omitted selectors once it yields, and ends the preview on a later one that differs", () => {
    const head = callText(entries).text.slice(0, -1);
    const omitted = createApplicationWriteIntentDecoderV1({});
    expect(omitted.binding).toBeNull();
    expect(omitted.push(head)).toEqual({
      target: { kind: "project" },
      applicationWrite: owned(decoded),
      key: applicationCallInputKeyV1(owned(decoded).operations),
    });
    expect(omitted.binding).toEqual({ target: { kind: "project" } });
    // A late target naming the assumed default changes nothing: no new candidate, no error.
    expect(omitted.push(',"target":{"kind":"project"}}')).toBeNull();
    expect(omitted.error).toBeNull();
    expect(omitted.finish()).toBeNull();
    for (const [selector, reason] of [
      [`"target":${JSON.stringify(program)}`, "target arrived"],
      [`"basis":${JSON.stringify(basis)}`, "basis arrived"],
    ] as const) {
      const late = createApplicationWriteIntentDecoderV1({});
      expect(late.push(head)).not.toBeNull();
      expect(late.push("," + selector + "}")).toBeNull();
      expect(late.error).toContain(reason);
      expect(late.binding).toBeNull();
    }
  });

  it("waits for a selector whose name arrived with the entries instead of assuming it", () => {
    const call = callText(entries, { tail: `,"basis":${JSON.stringify(basis)}` });
    const split = call.text.indexOf('"intent"');
    const decoder = createApplicationWriteIntentDecoderV1(scoped);
    // Every entry closes in the push that opens the basis: nothing is assumed, nothing yields.
    expect(decoder.push(call.text.slice(0, split))).toBeNull();
    expect(decoder.binding).toBeNull();
    expect(decoder.error).toBeNull();
    expect(decoder.push(call.text.slice(split))).toEqual({
      target: program,
      basis,
      applicationWrite: owned(decoded),
      key: applicationCallInputKeyV1(owned(decoded).operations),
    });
    expect(decoder.error).toBeNull();
  });

  it("joins short handles under a base sent first, and waits for one sent last", () => {
    const base = `b3:${"a".repeat(32)}:src/page.tsx`;
    const short = [tasks, { ...heading, target: `:s4@${authoredSiteHandleTag(`${base}:s4`)}` }];
    const joined = owned([tasks, { ...heading, target: `${base}:s4` }].map(decodedEntry));
    const first = callText(short, { head: `{"base":${JSON.stringify(base)},` });
    expect(feed(first.text, [first.ends[1]! + 1]).pushes[0]!.candidate?.applicationWrite).toEqual(
      joined,
    );
    // Sent last: the short-handle entry waits for base, and a base still arriving is waited for.
    const last = callText(short, { tail: `,"base":${JSON.stringify(base)}` });
    const open = last.text.indexOf("b3:");
    const { decoder, pushes } = feed(last.text, [last.ends[0]! + 1, last.ends[1]! + 1, open]);
    expect(pushes.map(({ candidate }) => candidate?.applicationWrite ?? null)).toEqual([
      owned([tasks]),
      null,
      null,
      joined,
    ]);
    expect(decoder.error).toBeNull();
  });

  it("an earlier selector a later one makes valid yields once the later one arrives", () => {
    // A program basis does not fit the assumed project target, so no prefix is a candidate yet.
    const call = callText(entries, {
      head: `{"basis":${JSON.stringify(basis)},`,
      tail: `,"target":${JSON.stringify(program)}`,
    });
    const split = call.text.lastIndexOf("}", call.text.length - 2);
    const decoder = createApplicationWriteIntentDecoderV1({});
    expect(decoder.push(call.text.slice(0, split))).toBeNull();
    expect(decoder.error).toBeNull();
    expect(decoder.push(call.text.slice(split))).toEqual({
      target: program,
      basis,
      applicationWrite: owned(decoded),
      key: applicationCallInputKeyV1(owned(decoded).operations),
    });
    expect(decoder.error).toBeNull();
  });

  it("a prefix the tool's validation refuses yields nothing and keeps the decoder open", () => {
    for (const invalid of [
      { kind: "area.create", slug: "NOT A SLUG" },
      { ...list, fills: { ...list.fills, collection: { ref: 5 } } },
    ]) {
      const call = callText([tasks, invalid, heading]);
      const { decoder, pushes } = feed(call.text, [call.ends[0]! + 1, call.ends[1]! + 1]);
      expect(pushes.map(({ candidate }) => candidate?.applicationWrite ?? null)).toEqual([
        owned([tasks]),
        null,
        null,
      ]);
      expect(decoder.error).toBeNull();
    }
  });

  it("ignores metadata, confirmation and whitespace in the candidate and its identity", () => {
    const plain = callText(entries);
    const metadata = '"metadata": { "title": "Tasks" }';
    const annotated = callText(entries, {
      head: "{ ",
      tail: `,\n "confirmation": { "operationId": "op", "assessmentId": "aa2_b3:x" }, ${metadata} `,
      spaced: true,
    });
    // Metadata closing first is no input either, nor is malformed metadata, which its save refuses.
    const first = callText(entries, { head: `{ ${metadata}, ` });
    const malformed = callText(entries, { tail: ',"metadata":{"summary":"x"}' });
    const candidates = (call: typeof plain) =>
      feed(call.text, [...call.ends.map((end) => end + 1), call.text.length - 2]).pushes.map(
        ({ candidate }) => candidate,
      );
    expect(candidates(annotated)).toEqual(candidates(plain));
    expect(candidates(first)).toEqual(candidates(plain));
    expect(candidates(malformed)).toEqual(candidates(plain));
    expect(candidates(plain).filter((candidate) => candidate !== null)).toHaveLength(3);
  });

  it.each([
    ["first", '{"dryRun":false,', ""],
    ["last", "{", ',"dryRun":false'],
  ])("a dryRun false sent %s changes nothing, cut at every byte", (_, head, tail) => {
    const call = callText(entries, { head, tail });
    const name = call.text.indexOf('"dryRun"') + '"dryRun"'.length - 1;
    // `false` closes at the delimiter after it.
    const wait = [name, call.text.indexOf("false", name) + "false".length] as const;
    for (let cut = 0; cut <= call.text.length; cut += 1) expectPrefixes(call, [cut], wait);
  });

  it.each([
    ["first", '{"dryRun":true,', ""],
    ["after metadata", '{"metadata":{"title":"x"},"dryRun":true,', ""],
    ["last", "{", ',"dryRun":true'],
    ["before a selector", "{", ',"dryRun":true,"target":{"kind":"project"}'],
  ])("a dryRun true sent %s ends the preview, cut at every byte", (_, head, tail) => {
    const call = callText(entries, { head, tail });
    const operations = (JSON.parse(call.text) as { operations: unknown[] }).operations;
    const name = call.text.indexOf('"dryRun"') + '"dryRun"'.length - 1;
    // `true` closes at the delimiter after it.
    const value = call.text.indexOf("true", name) + "true".length;
    const cutsOf = (cut: number) => [[cut], cut % 5 === 0 ? [cut, cut + 3] : []].flat();
    for (let cut = 0; cut <= call.text.length; cut += 1) {
      const { decoder, pushes } = feed(call.text, cutsOf(cut));
      let closed = 0;
      for (const { end, candidate, error } of pushes) {
        const now = call.ends.filter((at) => at < end).length;
        if (end > value) {
          expect(candidate, `cut at ${end}`).toBeNull();
          expect(error, `cut at ${end}`).toContain("dryRun writes nothing");
        } else if (end > name || now === closed) {
          // Before its value arrives, a dryRun is waited for: nothing new is yielded.
          expect(candidate, `cut at ${end}`).toBeNull();
          expect(error).toBeNull();
        } else {
          expect(candidate?.applicationWrite, `cut at ${end}`).toEqual(
            owned(operations.slice(0, now)),
          );
          closed = now;
        }
      }
      expect(decoder.binding).toBeNull();
      expect(decoder.finish()).toBeNull();
    }
  });

  it("waits for a dryRun value whose name arrived before any candidate", () => {
    const call = callText(entries, { tail: ',"dryRun":false' });
    const split = call.text.lastIndexOf("false");
    const decoder = createApplicationWriteIntentDecoderV1({});
    expect(decoder.push(call.text.slice(0, split))).toBeNull();
    expect(decoder.binding).toBeNull();
    expect(decoder.push(call.text.slice(split))).toEqual({
      target: { kind: "project" },
      applicationWrite: owned(decoded),
      key: applicationCallInputKeyV1(owned(decoded).operations),
    });
    expect(decoder.error).toBeNull();
  });

  it("refuses a dryRun that is not a boolean, as the tool does", () => {
    const decoder = createApplicationWriteIntentDecoderV1({});
    expect(decoder.push('{"dryRun":"true","operations":[' + JSON.stringify(tasks))).toBeNull();
    expect(decoder.error).toContain("dryRun");
  });

  it("the complete call is no new candidate; a truncated or malformed call ends the preview", () => {
    const call = callText(entries);
    const decoder = createApplicationWriteIntentDecoderV1({});
    expect(decoder.push(call.text.slice(0, call.ends[2]! + 1))).not.toBeNull();
    expect(decoder.push("]}")).toBeNull();
    expect(decoder.binding).toEqual({ target: { kind: "project" } });
    expect(decoder.finish()).toBeNull();
    expect(decoder.error).toBeNull();
    const truncated = createApplicationWriteIntentDecoderV1({});
    expect(truncated.push(call.text.slice(0, -2))).not.toBeNull();
    expect(truncated.finish()).toBeNull();
    expect(truncated.error).toContain("truncated");
    for (const malformed of [
      '{"operations":[],"unexpected":true}',
      '{"operations":[],"operations":[]}',
      call.text + "}",
    ]) {
      const decoder = createApplicationWriteIntentDecoderV1({});
      decoder.push(malformed);
      expect(decoder.error, malformed).not.toBeNull();
      expect(decoder.push("}")).toBeNull();
    }
  });
});

describe("a call's preparation input key", () => {
  const file = (n: number) => ({
    kind: "write",
    path: `src/v${n}.ts`,
    source: `export const v${n} = ${n};\n`,
  });
  const key = (request: object) =>
    sourceCallInputKeyV1({
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: SOURCE_EDIT_ADAPTER_V2.ownRequest(request),
    });

  it("lists one digest per entry and leaves out metadata", () => {
    const one = key({ files: [file(1)] });
    const two = key({ files: [file(1), file(2)] });
    // A longer request extends a shorter one entry by entry.
    expect(two.entries).toHaveLength(2);
    expect(two.entries[0]).toBe(one.entries[0]);
    expect(two.head).toBe(one.head);
    expect(sameCallInputKeyV1(one, two)).toBe(false);
    expect(sameCallInputKeyV1(key({ files: [file(1)], metadata: { title: "A" } }), one)).toBe(true);
    // An apply_patch is one entry; nothing equals an absent key.
    const patch = "*** Begin Patch\n*** Add File: src/a.ts\n+export const a = 1;\n*** End Patch";
    expect(
      sourceCallInputKeyV1({
        adapter: PATCH_SOURCE_ADAPTER_V3,
        request: PATCH_SOURCE_ADAPTER_V3.ownRequest({ patch }),
      }).entries,
    ).toHaveLength(1);
    expect(sameCallInputKeyV1(one, undefined)).toBe(false);
  });

  it("is the decoder's candidate identity: an equal key yields no new candidate", () => {
    const decoder = createSourceTargetIntentDecoderV1({ toolName: "source_edit" });
    const text = JSON.stringify({ files: [file(1)] });
    const candidate = decoder.push(text.slice(0, -1));
    expect(candidate?.key).toEqual(key({ files: [file(1)] }));
    // The arguments closing change no preparation input.
    expect(decoder.push("}")).toBeNull();
  });
});
