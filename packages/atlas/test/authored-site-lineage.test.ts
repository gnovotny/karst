import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import { buildCanonicalProjectSource } from "../src/accepted-project-source";
import {
  AuthoredSiteLineageError,
  authoredSiteLineageWitness,
  authoredSiteSpanFingerprint,
  decodeAuthoredSiteLineageWitness,
  decodeAuthoredSourceOriginSegmentV1,
  decodeAuthoredSourceRangeV1,
  encodeAuthoredSourceOriginSegmentV1,
  encodeAuthoredSourceRangeV1,
  encodeAuthoredSiteLineageWitness,
  validateAuthoredSiteLineageWitness,
  verifyAuthoredSiteLineageWitness,
  type AuthoredSourceOriginSegmentV1,
} from "../src/authored-site-lineage";
import {
  authoredSiteRoster,
  type AuthoredNfPathStep,
  type AuthoredSiteAddress,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
} from "../src/authored-site-roster";
import type { FinalProjectHeadRefV2 } from "../src/final-project-transition-codecs";
import type { AuthoredDeclarationRef } from "../src/project-correspondence";

const canonical = <P extends string>(prefix: P, digit: string): `${P}${string}` =>
  `${prefix}${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const APP = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "App",
} as const satisfies AuthoredDeclarationRef);
const step = (
  parentKind: AuthoredNfPathStep["parentKind"],
  role: AuthoredNfPathStep["role"],
  index: number,
): AuthoredNfPathStep => ({ parentKind, role, index });

function makeRoster(head: FinalProjectHeadRefV2, source: string): AuthoredSiteRoster {
  const elementStart = source.indexOf("<div");
  const elementEnd = source.indexOf("</div>") + "</div>".length;
  const declarationRef = {
    container: { kind: "module" as const, modulePath: "src/app.tsx" },
    siteId: "s0",
  };
  const elementRef = {
    container: { kind: "declaration" as const, declaration: APP },
    siteId: "s0",
  };
  const declarationPath = [step("Module", "statement", 0)] as const;
  const elementPath = [
    ...declarationPath,
    step("ComponentDecl", "body", 0),
    step("Block", "statement", 0),
    step("Return", "value", 0),
  ] as const;
  const rows: readonly AuthoredSiteRosterRow[] = [
    {
      kind: "declaration",
      ref: declarationRef,
      sourceParent: null,
      occurrencePath: declarationPath,
      contentId: canonical("b3:", "1"),
      span: { start: 0, end: source.length },
      nfKind: "ComponentDecl",
      declarations: [APP],
    },
    {
      kind: "element",
      ref: elementRef,
      sourceParent: declarationRef,
      occurrencePath: elementPath,
      contentId: canonical("b3:", "2"),
      span: { start: elementStart, end: elementEnd },
      head: { kind: "intrinsic", tag: "div" },
      syntacticParent: null,
      attributes: { literal: [], nonLiteral: false },
      childPath: elementPath.slice(declarationPath.length),
    },
  ];
  return authoredSiteRoster({ revision: 1, head, rows });
}

function repeatedRoster(head: FinalProjectHeadRefV2, source: string): AuthoredSiteRoster {
  const declarationRef = {
    container: { kind: "module" as const, modulePath: "src/app.tsx" },
    siteId: "s0",
  };
  const declarationPath = [step("Module", "statement", 0)] as const;
  const base = [
    ...declarationPath,
    step("ComponentDecl", "body", 0),
    step("Block", "statement", 0),
    step("Return", "value", 0),
  ] as const;
  const first = source.indexOf("<div>");
  const second = source.indexOf("<div>", first + 1);
  const length = "<div>x</div>".length;
  return authoredSiteRoster({
    revision: 1,
    head,
    rows: [
      {
        kind: "declaration",
        ref: declarationRef,
        sourceParent: null,
        occurrencePath: declarationPath,
        contentId: canonical("b3:", "1"),
        span: { start: 0, end: source.length },
        nfKind: "ComponentDecl",
        declarations: [APP],
      },
      ...[first, second].map((start, index): AuthoredSiteRosterRow => ({
        kind: "element",
        ref: {
          container: { kind: "declaration" as const, declaration: APP },
          siteId: `s${index}`,
        },
        sourceParent: declarationRef,
        occurrencePath: [...base, step("ArrayLit", "element", index)],
        contentId: canonical("b3:", String(index + 2)),
        span: { start, end: start + length },
        head: { kind: "intrinsic", tag: "div" },
        syntacticParent: null,
        attributes: { literal: [], nonLiteral: false },
        childPath: [...base, step("ArrayLit", "element", index)].slice(declarationPath.length),
      })),
    ],
  });
}

async function fixture(
  previousText = "function App(){return <div>x</div>}",
  nextText = previousText,
) {
  const previousHead: FinalProjectHeadRefV2 = {
    sessionId: "session",
    walEpoch: "epoch",
    seq: 4,
    projectId: canonical("npr2_b3:", "a"),
  };
  const nextHead: FinalProjectHeadRefV2 = {
    sessionId: "session",
    walEpoch: "epoch",
    seq: 5,
    projectId: canonical("npr2_b3:", "b"),
  };
  const previousSource = await buildCanonicalProjectSource({
    revision: 1,
    files: [{ path: "src/app.tsx", kind: "module", bytes: new TextEncoder().encode(previousText) }],
  });
  const nextSource = await buildCanonicalProjectSource({
    revision: 1,
    files: [{ path: "src/app.tsx", kind: "module", bytes: new TextEncoder().encode(nextText) }],
  });
  const previousRoster = makeRoster(previousHead, previousText);
  const nextRoster = makeRoster(nextHead, nextText);
  const previous: AuthoredSiteAddress = {
    rosterId: previousRoster.rosterId,
    ref: previousRoster.rows[1]!.ref,
  };
  const next: AuthoredSiteAddress = { rosterId: nextRoster.rosterId, ref: nextRoster.rows[1]!.ref };
  const origin: AuthoredSourceOriginSegmentV1 = {
    previous: { modulePath: "src/app.tsx", ...previousRoster.rows[1]!.span },
    next: { modulePath: "src/app.tsx", ...nextRoster.rows[1]!.span },
  };
  const witness = authoredSiteLineageWitness({
    revision: 1,
    fromHead: previousHead,
    toHead: nextHead,
    previousSourceManifestId: previousSource.manifest.manifestId,
    nextSourceManifestId: nextSource.manifest.manifestId,
    previous,
    next,
    previousSpanFingerprint: await authoredSiteSpanFingerprint(
      previousRoster,
      previous,
      previousSource,
    ),
    nextSpanFingerprint: await authoredSiteSpanFingerprint(nextRoster, next, nextSource),
    originMap: [origin],
  });
  return {
    previousSource,
    nextSource,
    previousRoster,
    nextRoster,
    previous,
    next,
    origin,
    witness,
  };
}

describe("retained authored-site lineage evidence", () => {
  test("round-trips immutable canonical evidence and verifies exact retained source", async () => {
    const value = await fixture();
    const bytes = encodeAuthoredSiteLineageWitness(value.witness);
    expect(decodeAuthoredSiteLineageWitness(bytes)).toEqual(value.witness);
    await expect(
      verifyAuthoredSiteLineageWitness(value.witness, {
        previousSource: value.previousSource,
        nextSource: value.nextSource,
        previousRoster: value.previousRoster,
        nextRoster: value.nextRoster,
        authenticatedOriginMap: [value.origin],
        declarationPairs: [{ previous: APP, next: APP }],
      }),
    ).resolves.toEqual(value.witness);
    expect(Object.isFrozen(value.witness)).toBe(true);
    expect(Object.isFrozen(value.witness.originMap)).toBe(true);
  });

  test("snapshots the complete verification basis before asynchronous hashing", async () => {
    const value = await fixture();
    const previousFiles = [...value.previousSource.source.files];
    const authenticatedOriginMap = [value.origin] as [AuthoredSourceOriginSegmentV1];
    const declarationPairs = [{ previous: APP, next: APP }];
    const pending = verifyAuthoredSiteLineageWitness(value.witness, {
      previousSource: {
        ...value.previousSource,
        source: { revision: 1, files: previousFiles },
        nodes: [...value.previousSource.nodes],
      },
      nextSource: value.nextSource,
      previousRoster: value.previousRoster,
      nextRoster: value.nextRoster,
      authenticatedOriginMap,
      declarationPairs,
    });
    previousFiles.length = 0;
    authenticatedOriginMap.pop();
    declarationPairs.length = 0;
    await expect(pending).resolves.toEqual(value.witness);
  });

  test("equal bytes never create evidence without the authenticated origin map", async () => {
    const value = await fixture();
    const unrelated: AuthoredSourceOriginSegmentV1 = {
      previous: { modulePath: "src/app.tsx", start: 0, end: 8 },
      next: { modulePath: "src/app.tsx", start: 0, end: 8 },
    };
    await expect(
      verifyAuthoredSiteLineageWitness(value.witness, {
        previousSource: value.previousSource,
        nextSource: value.nextSource,
        previousRoster: value.previousRoster,
        nextRoster: value.nextRoster,
        authenticatedOriginMap: [unrelated],
        declarationPairs: [{ previous: APP, next: APP }],
      }),
    ).rejects.toMatchObject({ reason: "basis-mismatch" });
  });

  test("refuses non-member or irrelevant declaration correspondence facts", async () => {
    const value = await fixture();
    const fabricated = {
      scope: "module",
      modulePath: "src/app.tsx",
      localName: "NotInRoster",
    } as const satisfies AuthoredDeclarationRef;
    await expect(
      verifyAuthoredSiteLineageWitness(value.witness, {
        previousSource: value.previousSource,
        nextSource: value.nextSource,
        previousRoster: value.previousRoster,
        nextRoster: value.nextRoster,
        authenticatedOriginMap: [value.origin],
        declarationPairs: [
          { previous: APP, next: APP },
          { previous: fabricated, next: fabricated },
        ],
      }),
    ).rejects.toMatchObject({ reason: "basis-mismatch" });
  });

  test("refuses a repeated-equal endpoint cross-map in both origin directions", async () => {
    const source = "function App(){return [<div>x</div>,<div>x</div>]}";
    const previousHead: FinalProjectHeadRefV2 = {
      sessionId: "cross",
      walEpoch: "epoch",
      seq: 20,
      projectId: canonical("npr2_b3:", "4"),
    };
    const nextHead: FinalProjectHeadRefV2 = {
      sessionId: "cross",
      walEpoch: "epoch",
      seq: 21,
      projectId: canonical("npr2_b3:", "5"),
    };
    const previousSource = await buildCanonicalProjectSource({
      revision: 1,
      files: [{ path: "src/app.tsx", kind: "module", bytes: new TextEncoder().encode(source) }],
    });
    const nextSource = await buildCanonicalProjectSource({
      revision: 1,
      files: [{ path: "src/app.tsx", kind: "module", bytes: new TextEncoder().encode(source) }],
    });
    const previousRoster = repeatedRoster(previousHead, source);
    const nextRoster = repeatedRoster(nextHead, source);
    const address = (roster: AuthoredSiteRoster, index: number): AuthoredSiteAddress => ({
      rosterId: roster.rosterId,
      ref: roster.rows[index]!.ref,
    });
    const previous = address(previousRoster, 1);
    const next = address(nextRoster, 1);
    const range = (roster: AuthoredSiteRoster, index: number) => ({
      modulePath: "src/app.tsx",
      ...roster.rows[index]!.span,
    });
    const originMap: readonly [AuthoredSourceOriginSegmentV1, AuthoredSourceOriginSegmentV1] = [
      { previous: range(previousRoster, 1), next: range(nextRoster, 2) },
      { previous: range(previousRoster, 2), next: range(nextRoster, 1) },
    ];
    const witness = authoredSiteLineageWitness({
      revision: 1,
      fromHead: previousHead,
      toHead: nextHead,
      previousSourceManifestId: previousSource.manifest.manifestId,
      nextSourceManifestId: nextSource.manifest.manifestId,
      previous,
      next,
      previousSpanFingerprint: await authoredSiteSpanFingerprint(
        previousRoster,
        previous,
        previousSource,
      ),
      nextSpanFingerprint: await authoredSiteSpanFingerprint(nextRoster, next, nextSource),
      originMap,
    });
    await expect(
      verifyAuthoredSiteLineageWitness(witness, {
        previousSource,
        nextSource,
        previousRoster,
        nextRoster,
        authenticatedOriginMap: originMap,
        declarationPairs: [{ previous: APP, next: APP }],
      }),
    ).rejects.toMatchObject({ reason: "invalid-origin-map" });
  });

  test("rejects digest-valid incomplete coverage and digest tampering", async () => {
    const value = await fixture();
    const badOrigin: AuthoredSourceOriginSegmentV1 = {
      previous: { ...value.origin.previous, end: value.origin.previous.end - 1 },
      next: { ...value.origin.next, end: value.origin.next.end - 1 },
    };
    const { witnessId: _witnessId, ...payload } = value.witness;
    const bad = authoredSiteLineageWitness({ ...payload, originMap: [badOrigin] });
    await expect(
      verifyAuthoredSiteLineageWitness(bad, {
        previousSource: value.previousSource,
        nextSource: value.nextSource,
        previousRoster: value.previousRoster,
        nextRoster: value.nextRoster,
        authenticatedOriginMap: [badOrigin],
        declarationPairs: [{ previous: APP, next: APP }],
      }),
    ).rejects.toMatchObject({ reason: "invalid-origin-map" });
    expect(() =>
      validateAuthoredSiteLineageWitness({
        ...value.witness,
        witnessId: canonical("aslw1_b3:", "f"),
      }),
    ).toThrow(AuthoredSiteLineageError);
  });

  test("sorts origins canonically and refuses overlap", async () => {
    const value = await fixture("function App(){return <div>xy</div>}");
    const span = value.origin.previous;
    const middle = span.start + 5;
    const left = {
      previous: { ...span, end: middle },
      next: { ...span, end: middle },
    };
    const right = {
      previous: { ...span, start: middle },
      next: { ...span, start: middle },
    };
    const { witnessId: _witnessId, ...payload } = value.witness;
    const sorted = authoredSiteLineageWitness({ ...payload, originMap: [right, left] });
    expect(sorted.originMap[0]).toEqual(left);
    expect(() =>
      authoredSiteLineageWitness({
        ...payload,
        originMap: [
          left,
          {
            previous: { ...span, start: middle - 1 },
            next: { ...span, start: middle - 1 },
          },
        ],
      }),
    ).toThrowError(/overlaps/);
    expect(() =>
      authoredSiteLineageWitness({
        ...payload,
        originMap: [
          {
            previous: { ...span, start: 255, end: 300 },
            next: { ...span, start: 400, end: 445 },
          },
          {
            previous: { ...span, start: 256, end: 270 },
            next: { ...span, start: 500, end: 514 },
          },
        ],
      }),
    ).toThrowError(/overlaps/);
  });

  test("treats parser spans as UTF-16 offsets and refuses split surrogate boundaries", async () => {
    const source = "/*é😀*/function App(){return <div>😀x</div>}";
    const value = await fixture(source);
    await expect(
      verifyAuthoredSiteLineageWitness(value.witness, {
        previousSource: value.previousSource,
        nextSource: value.nextSource,
        previousRoster: value.previousRoster,
        nextRoster: value.nextRoster,
        authenticatedOriginMap: [value.origin],
        declarationPairs: [{ previous: APP, next: APP }],
      }),
    ).resolves.toEqual(value.witness);

    const emoji = source.indexOf("😀", source.indexOf("<div"));
    const split = {
      previous: { modulePath: "src/app.tsx", start: emoji + 1, end: emoji + 2 },
      next: { modulePath: "src/app.tsx", start: emoji + 1, end: emoji + 2 },
    };
    const { witnessId: _witnessId, ...payload } = value.witness;
    const bad = authoredSiteLineageWitness({ ...payload, originMap: [split] });
    await expect(
      verifyAuthoredSiteLineageWitness(bad, {
        previousSource: value.previousSource,
        nextSource: value.nextSource,
        previousRoster: value.previousRoster,
        nextRoster: value.nextRoster,
        authenticatedOriginMap: [split],
        declarationPairs: [{ previous: APP, next: APP }],
      }),
    ).rejects.toMatchObject({ reason: "source-mismatch" });
  });

  test("public decoders own only genuine bounded Uint8Array carriers without invoking hooks", async () => {
    const value = await fixture();
    const rangeBytes = encodeAuthoredSourceRangeV1(value.origin.previous);
    const originBytes = encodeAuthoredSourceOriginSegmentV1(value.origin);
    const witnessBytes = encodeAuthoredSiteLineageWitness(value.witness);
    const cases = [
      [rangeBytes, decodeAuthoredSourceRangeV1],
      [originBytes, decodeAuthoredSourceOriginSegmentV1],
      [witnessBytes, decodeAuthoredSiteLineageWitness],
    ] as const;
    for (const [bytes, decode] of cases) {
      let invoked = false;
      const carrier = new Uint8Array(bytes);
      Object.defineProperty(carrier, "byteLength", {
        get() {
          invoked = true;
          throw new Error("hook");
        },
      });
      Object.defineProperty(carrier, Symbol.iterator, {
        value() {
          invoked = true;
          throw new Error("hook");
        },
      });
      expect(() => decode(carrier)).not.toThrow();
      expect(invoked).toBe(false);

      class HostileBytes extends Uint8Array {}
      Object.defineProperties(HostileBytes.prototype, {
        byteLength: {
          get() {
            invoked = true;
            throw new Error("hook");
          },
        },
        [Symbol.iterator]: {
          value() {
            invoked = true;
            throw new Error("hook");
          },
        },
      });
      expect(() => decode(new HostileBytes(bytes) as Uint8Array)).toThrowError(
        /genuine Uint8Array/,
      );
      expect(invoked).toBe(false);

      let prototypeTrap = false;
      const proxy = new Proxy(bytes, {
        getPrototypeOf() {
          prototypeTrap = true;
          throw new Error("prototype trap");
        },
      });
      expect(() => decode(proxy as Uint8Array)).toThrowError(/not readable canonical bytes/);
      expect(prototypeTrap).toBe(false);
    }
    expect(() =>
      decodeAuthoredSiteLineageWitness(new Uint8Array(4 * 1024 * 1024 + 1)),
    ).toThrowError(/exceeds 4 MiB/);
    const { witnessId: _witnessId, ...payload } = value.witness;
    expect(() =>
      authoredSiteLineageWitness({
        ...payload,
        originMap: new Array(65_537) as never,
      }),
    ).toThrowError(/item bound/);
    expect(() =>
      authoredSiteLineageWitness({
        ...payload,
        fromHead: { ...payload.fromHead, sessionId: "é".repeat(2 * 1024 * 1024 + 1) },
      }),
    ).toThrowError(/4 MiB|UTF-8 bound/);

    let lateProxyTrap = false;
    const lateProxy = new Proxy(
      {},
      {
        ownKeys() {
          lateProxyTrap = true;
          throw new Error("late proxy");
        },
        getOwnPropertyDescriptor() {
          lateProxyTrap = true;
          throw new Error("late proxy");
        },
      },
    );
    const largePath = "m".repeat(2_048);
    const largeSegment = {
      previous: { modulePath: largePath, start: 0, end: 1 },
      next: { modulePath: largePath, start: 0, end: 1 },
    };
    expect(() =>
      authoredSiteLineageWitness({
        ...payload,
        originMap: [...Array.from({ length: 1_100 }, () => largeSegment), lateProxy] as never,
      }),
    ).toThrowError(/aggregate 4 MiB work bound/);
    expect(lateProxyTrap).toBe(false);
  });
});
