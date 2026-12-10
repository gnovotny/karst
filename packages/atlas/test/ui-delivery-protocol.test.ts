import { describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  decodeUiDeliveryLineV1,
  encodeUiDeliveryLineV1,
  readUiDeliveryFramesV1,
  UiDeliveryProtocolErrorV1,
  UiDeliveryTranscriptV1,
  uiDeliveryPayloadHashV1,
  ownUiConfirmedRouteV1,
  ownUiDeliveryFrameV1,
  ownUiNavigationAdmissionV1,
  ownUiNavigationIntentV1,
  ownUiPromotionDiscardV1,
  ownUiPromotionDiscardResultV1,
  ownUiRouteReceiptResultV1,
  ownUiRouteReceiptV1,
  type UiDeliveryOpenV1,
  type UiDeliveryRecordEnvelopeV1,
  type UiNavigationAdmissionV1,
  type UiRouteLevelTargetV1,
} from "../src/ui-delivery-protocol";
import {
  UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1,
  UiNavigationCorrelationV1,
  checkUiNavigationOpenV1,
} from "../src/ui-navigation-correlation";
import { uiRouteLevelFrameAddressV1, uiRouteLevelFrameIdV1 } from "../src/ui-plan";

const bytes = new TextEncoder().encode("S4 protocol fixture");
const image = hashCanonicalId("b3:", bytes);
const scope = hashCanonicalId("cse1_b3:", bytes);

function open(): UiDeliveryOpenV1 {
  return {
    revision: 1,
    kind: "delivery-open",
    deliveryId: "delivery-1",
    browserClientId: "client-1",
    releaseImageId: image,
    versionId: image,
    cursor: { epoch: "feed-1", seq: 4 },
    servingPinId: "pin-b",
    predecessorImageId: image,
    predecessorVersionId: image,
    predecessorPinId: "pin-a",
    clientScopeEpoch: scope,
    route: { pathname: "/tasks", search: "", routeId: "tasks" },
    targetFrameId: "tasks-frame",
    targetOccurrenceId: "tasks-root",
    navigation: null,
    uiPlanDigest: image,
    nativeDataDigest: image,
    clientModules: [{ entryKey: "assets/editor.js", digest: image, exportName: "default" }],
  };
}

function envelope(payload: string): UiDeliveryRecordEnvelopeV1 {
  return {
    revision: 1,
    kind: "record-envelope",
    deliveryId: "delivery-1",
    index: 0,
    nativeKind: "records",
    frameId: "tasks-frame",
    address: "tasks-root",
    payloadHash: uiDeliveryPayloadHashV1(payload),
    dependencyAcceptanceDigest: image,
  };
}

describe("post-bootstrap UI delivery outer protocol", () => {
  it("pairs a hashed native record and requires an exact terminal witness after visible forwarding", () => {
    const payload = JSON.stringify({
      id: "tasks-frame",
      version: 1,
      r: { "": { kind: "html", value: "<h1>new</h1>" } },
    });
    const transcript = new UiDeliveryTranscriptV1();
    const seen: string[] = [];
    expect(transcript.accept(open()).kind).toBe("open");
    expect(transcript.accept(envelope(payload)).kind).toBe("envelope");
    const record = transcript.accept({
      revision: 1,
      kind: "native-record",
      deliveryId: "delivery-1",
      payload,
    });
    if (record.kind === "record") seen.push(record.payload);
    expect(seen).toEqual([payload]);
    expect(() => transcript.finishEof()).toThrowError(UiDeliveryProtocolErrorV1);
    const completion = {
      revision: 1 as const,
      kind: "delivery-complete" as const,
      deliveryId: "delivery-1",
      recordCount: 1,
      finalHash: transcript.finalHash,
      addressedSetDigest: transcript.addressedSetDigest,
    };
    expect(transcript.accept(completion).kind).toBe("complete");
    expect(() => transcript.finishEof()).not.toThrow();
    expect(decodeUiDeliveryLineV1(encodeUiDeliveryLineV1(completion))).toEqual(completion);
  });

  it("refuses a gap, unpaired record, wrong payload hash and incomplete stream", () => {
    const payload = '{"type":"html"}';
    const gap = new UiDeliveryTranscriptV1();
    gap.accept(open());
    expect(() => gap.accept({ ...envelope(payload), index: 1 })).toThrowError(/sequence/);
    expect(() =>
      gap.accept({ revision: 1, kind: "native-record", deliveryId: "delivery-1", payload }),
    ).toThrowError(/closed/);
    expect(() => gap.finishEof()).toThrowError(/incomplete/);

    const unpaired = new UiDeliveryTranscriptV1();
    unpaired.accept(open());
    expect(() =>
      unpaired.accept({ revision: 1, kind: "native-record", deliveryId: "delivery-1", payload }),
    ).toThrowError(/unpaired/);

    const wrongHash = new UiDeliveryTranscriptV1();
    wrongHash.accept(open());
    wrongHash.accept(envelope(payload));
    expect(() =>
      wrongHash.accept({
        revision: 1,
        kind: "native-record",
        deliveryId: "delivery-1",
        payload: '{"type":"slot"}',
      }),
    ).toThrowError(/payload-hash/);
    expect(() =>
      wrongHash.accept({ revision: 1, kind: "native-record", deliveryId: "delivery-1", payload }),
    ).toThrowError(/closed/);
  });

  it("refuses a forged completion and extra outer fields", () => {
    const transcript = new UiDeliveryTranscriptV1();
    transcript.accept(open());
    expect(() =>
      transcript.accept({
        revision: 1,
        kind: "delivery-complete",
        deliveryId: "delivery-1",
        recordCount: 0,
        finalHash: image,
        addressedSetDigest: image,
      }),
    ).toThrowError(/terminal-proof/);
    expect(() =>
      decodeUiDeliveryLineV1(
        new TextEncoder().encode(`${JSON.stringify({ ...open(), browserSelectedImage: image })}\n`),
      ),
    ).toThrowError(/extra key/);
  });

  it("carries server observation evidence on a record envelope inside the transcript hash", () => {
    const payload = JSON.stringify({
      id: "tasks-frame",
      version: 1,
      r: { "": { kind: "html", value: '<h1 data-tro="delivery-1.0">new</h1>' } },
    });
    const table = {
      attempt: "delivery-1",
      offset: { rows: 0, instances: 0, sites: 0, containers: 0 },
      containers: [{ kind: "module", modulePath: "app/tasks.tsx" }],
      sites: [["intrinsic", 0, "s1"]],
      instances: [],
      rows: [[0, null]],
    };
    const observed = { ...envelope(payload), observation: table };
    const owned = decodeUiDeliveryLineV1(
      encodeUiDeliveryLineV1(observed as UiDeliveryRecordEnvelopeV1),
    );
    expect(owned).toEqual(observed);
    const finalHash = (value: UiDeliveryRecordEnvelopeV1) => {
      const transcript = new UiDeliveryTranscriptV1();
      transcript.accept(open());
      transcript.accept(value);
      transcript.accept({ revision: 1, kind: "native-record", deliveryId: "delivery-1", payload });
      return transcript.finalHash;
    };
    const hash = finalHash(owned as UiDeliveryRecordEnvelopeV1);
    expect(hash).not.toBe(finalHash(envelope(payload)));
    expect(hash).not.toBe(
      finalHash({ ...observed, observation: { ...table, rows: [] } } as UiDeliveryRecordEnvelopeV1),
    );
    // The decoder owns the field as plain JSON only; a malformed table is downgraded by its consumer.
    expect(ownUiDeliveryFrameV1({ ...observed, observation: { attempt: "other" } })).toMatchObject({
      observation: { attempt: "other" },
    });
    // A non-object, over-deep or over-bound value fails the envelope: KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY `shape` at its path.
    const refusal = (bad: unknown) => {
      try {
        ownUiDeliveryFrameV1(bad);
      } catch (error) {
        expect(error).toBeInstanceOf(UiDeliveryProtocolErrorV1);
        return (error as UiDeliveryProtocolErrorV1).params;
      }
      throw new Error("expected a refusal");
    };
    expect(refusal({ ...observed, observation: [table] })).toEqual({
      reason: "shape",
      field: "record-envelope.observation",
    });
    expect(refusal({ ...observed, observation: "{}" })).toEqual({
      reason: "shape",
      field: "record-envelope.observation",
    });
    expect(refusal({ ...observed, observation: { a: [[[[[[[[1]]]]]]]] } })).toEqual({
      reason: "shape",
      field: "record-envelope.observation.a[0][0][0][0][0][0][0] (depth)",
    });
    expect(
      refusal({
        ...observed,
        observation: { ...table, rows: Array.from({ length: 200_000 }, () => [0, null]) },
      }),
    ).toEqual({ reason: "shape", field: "record-envelope.observation (size)" });
    expect(() => ownUiDeliveryFrameV1({ ...observed, observations: table })).toThrowError(
      /extra key/,
    );
    expect(() => ownUiDeliveryFrameV1({ ...open(), observation: table })).toThrowError(/extra key/);
  });

  it("reads split transport chunks and rejects clean EOF without the terminal witness", async () => {
    const payload = JSON.stringify({
      id: "tasks-frame",
      version: 1,
      r: { "": { kind: "html", value: "<h1>new</h1>" } },
    });
    const proof = new UiDeliveryTranscriptV1();
    const records = [
      open(),
      envelope(payload),
      { revision: 1 as const, kind: "native-record" as const, deliveryId: "delivery-1", payload },
    ];
    for (const record of records) proof.accept(record);
    const complete = {
      revision: 1 as const,
      kind: "delivery-complete" as const,
      deliveryId: "delivery-1",
      recordCount: 1,
      finalHash: proof.finalHash,
      addressedSetDigest: proof.addressedSetDigest,
    };
    const transport = (includeComplete: boolean): ReadableStream<Uint8Array> => {
      const encoded = new Uint8Array(
        Buffer.concat(
          [...records, ...(includeComplete ? [complete] : [])].map((record) =>
            Buffer.from(encodeUiDeliveryLineV1(record)),
          ),
        ),
      );
      return new ReadableStream({
        start(controller) {
          for (let offset = 0; offset < encoded.byteLength; offset += 7) {
            controller.enqueue(encoded.subarray(offset, offset + 7));
          }
          controller.close();
        },
      });
    };
    const seen: string[] = [];
    for await (const frame of readUiDeliveryFramesV1(transport(true))) seen.push(frame.kind);
    expect(seen).toEqual([
      "delivery-open",
      "record-envelope",
      "native-record",
      "delivery-complete",
    ]);
    await expect(async () => {
      for await (const _frame of readUiDeliveryFramesV1(transport(false))) {
        /* consume */
      }
    }).rejects.toThrowError(/incomplete/);
  });
});

const imageB = hashCanonicalId("b3:", new TextEncoder().encode("S5 image B"));
const level = (routeId: string, params: Record<string, string> = {}): UiRouteLevelTargetV1 => ({
  routeId,
  frameId: uiRouteLevelFrameIdV1(routeId),
  params,
});
const scopeB = hashCanonicalId("cse1_b3:", new TextEncoder().encode("S5 scope B"));
const destination = (
  pathname: string,
  leaf: string,
  levels: readonly UiRouteLevelTargetV1[],
  releaseImageId = image,
  clientScopeEpoch = scope,
) => ({
  releaseImageId,
  versionId: releaseImageId,
  clientScopeEpoch,
  route: { pathname, search: "", routeId: leaf },
  levels,
});
/** A route-level open for `target`, addressed exactly as the codec requires. */
const levelOpenFor = (target: UiRouteLevelTargetV1, epoch = 2): UiDeliveryOpenV1 => ({
  ...open(),
  targetFrameId: uiRouteLevelFrameAddressV1(target),
  targetOccurrenceId: target.routeId,
  navigation: { epoch, target },
});
const intent = (epoch: number, pathname: string, adopt: readonly string[] = []) =>
  ownUiNavigationIntentV1({
    revision: 1,
    kind: "navigation-intent",
    epoch,
    url: { pathname, search: "" },
    adopt,
  });
const receipt = (
  epoch: number,
  pathname: string,
  deliveries: readonly string[],
  releaseImageId = image,
) =>
  ownUiRouteReceiptV1({
    revision: 1,
    kind: "route-receipt",
    epoch,
    url: { pathname, search: "" },
    releaseImageId,
    deliveries,
  });
const home = Object.freeze({
  url: Object.freeze({ pathname: "/", search: "" }),
  releaseImageId: image,
  versionId: image,
});

describe("levelled navigation wire records", () => {
  it("round-trips every navigation record and a route-level delivery-open", () => {
    const target = level("tasks", { id: "7", taskId: "3" });
    const records = [
      [
        ownUiNavigationIntentV1,
        {
          revision: 1,
          kind: "navigation-intent",
          epoch: 2,
          url: { pathname: "/projects/7/tasks", search: "?q=1" },
          adopt: ["udd1_a", "udd1_b"],
        },
      ],
      [
        ownUiNavigationAdmissionV1,
        {
          revision: 1,
          kind: "navigation-accepted",
          epoch: 2,
          releaseImageId: image,
          versionId: image,
          clientScopeEpoch: scope,
          route: { pathname: "/projects/7/tasks", search: "?q=1", routeId: "tasks" },
          levels: [
            level("project", { id: "7" }),
            target,
            { ...level("filters"), search: { page: 2, tags: ["a"] } },
          ],
          adopted: ["udd1_a"],
        },
      ],
      [
        ownUiNavigationAdmissionV1,
        { revision: 1, kind: "navigation-refused", epoch: 2, reason: "superseded" },
      ],
      [
        ownUiRouteReceiptV1,
        {
          revision: 1,
          kind: "route-receipt",
          epoch: 2,
          url: { pathname: "/", search: "" },
          releaseImageId: image,
          deliveries: ["udd1_a"],
        },
      ],
      [ownUiRouteReceiptResultV1, { revision: 1, kind: "route-confirmed", epoch: 2, route: home }],
      [
        ownUiRouteReceiptResultV1,
        { revision: 1, kind: "route-receipt-refused", epoch: 2, reason: "incomplete" },
      ],
      [ownUiConfirmedRouteV1, home],
      [ownUiPromotionDiscardV1, { revision: 1, kind: "discard-promotion", epoch: 2 }],
      [ownUiPromotionDiscardResultV1, { revision: 1, kind: "promotion-discarded", epoch: 2 }],
      [
        ownUiPromotionDiscardResultV1,
        { revision: 1, kind: "promotion-discard-refused", epoch: 2, reason: "superseded" },
      ],
    ] as const;
    for (const [own, value] of records) {
      const owned = (own as (value: unknown) => unknown)(JSON.parse(JSON.stringify(value)));
      expect(owned).toEqual(value);
      expect(Object.isFrozen(owned)).toBe(true);
    }
    const levelOpen = levelOpenFor(target);
    expect(decodeUiDeliveryLineV1(encodeUiDeliveryLineV1(levelOpen))).toEqual(levelOpen);
    const searchOpen = levelOpenFor({ ...level("tasks", { id: "7" }), search: { q: "x" } });
    expect(decodeUiDeliveryLineV1(encodeUiDeliveryLineV1(searchOpen))).toEqual(searchOpen);
    const superseded = {
      revision: 1 as const,
      kind: "delivery-abort" as const,
      deliveryId: "delivery-1",
      reason: "superseded" as const,
    };
    expect(ownUiDeliveryFrameV1(superseded)).toEqual(superseded);
  });

  it("carries a third-level native route id, which embeds its ancestors' ids, in every record that names it", () => {
    // A native route id nests its parent's id percent-encoded; the real three-level project route
    // `/` > `/projects/:id` > `/tasks` has a 520-character leaf id (host and browser integration trace).
    const nest = (parent: string | null, path: string, index: readonly number[]) =>
      `route:${encodeURIComponent(JSON.stringify(["v2", parent, path, "src/App.tsx#routes", index, null]))}`;
    const leaf = nest(nest(nest(null, "/", [0]), "/projects/:id", [0, 0]), "/tasks", [0, 0, 0]);
    expect(leaf.length).toBeGreaterThan(256);
    const target = level(leaf, { id: "7" });
    const accepted = {
      revision: 1,
      kind: "navigation-accepted",
      epoch: 2,
      releaseImageId: image,
      versionId: image,
      clientScopeEpoch: scope,
      route: { pathname: "/projects/7/tasks", search: "", routeId: leaf },
      levels: [target],
      adopted: [],
    };
    expect(ownUiNavigationAdmissionV1(JSON.parse(JSON.stringify(accepted)))).toEqual(accepted);
    const levelOpen = { ...levelOpenFor(target), route: accepted.route };
    expect(decodeUiDeliveryLineV1(encodeUiDeliveryLineV1(levelOpen))).toEqual(levelOpen);
    expect(() =>
      ownUiNavigationAdmissionV1({
        ...accepted,
        route: { ...accepted.route, routeId: "r".repeat(8 * 1024 + 1) },
      }),
    ).toThrow(/route.routeId/);
  });

  it("refuses a hash URL, underived frame id, unsorted params or adoption, and a mismatched level open", () => {
    const base = {
      revision: 1,
      kind: "navigation-intent",
      epoch: 2,
      url: { pathname: "/a", search: "" },
      adopt: [],
    };
    expect(() =>
      ownUiNavigationIntentV1({ ...base, url: { pathname: "/a#top", search: "" } }),
    ).toThrow(/url.pathname/);
    expect(() =>
      ownUiNavigationIntentV1({ ...base, url: { pathname: "/a", search: "", hash: "#top" } }),
    ).toThrow(/KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY/);
    expect(() => ownUiNavigationIntentV1({ ...base, epoch: 0 })).toThrow(/epoch/);
    expect(() => ownUiNavigationIntentV1({ ...base, adopt: ["udd1_b", "udd1_a"] })).toThrow(
      /adopt/,
    );
    expect(() => ownUiNavigationIntentV1({ ...base, adopt: ["udd1_a", "udd1_a"] })).toThrow(
      /adopt/,
    );
    expect(() => ownUiNavigationIntentV1({ ...base, releaseImageId: image })).toThrow(/extra key/);
    expect(() =>
      ownUiPromotionDiscardV1({ revision: 1, kind: "discard-promotion", epoch: 0 }),
    ).toThrow(/epoch/);
    expect(() =>
      ownUiPromotionDiscardV1({
        revision: 1,
        kind: "discard-promotion",
        epoch: 2,
        releaseImageId: image,
      }),
    ).toThrow(/extra key/);
    expect(() =>
      ownUiPromotionDiscardResultV1({
        revision: 1,
        kind: "promotion-discard-refused",
        epoch: 2,
        reason: "unknown",
      }),
    ).toThrow(/reason/);
    const accepted = {
      revision: 1,
      kind: "navigation-accepted",
      epoch: 2,
      releaseImageId: image,
      versionId: image,
      clientScopeEpoch: scope,
      route: { pathname: "/a", search: "", routeId: "a" },
      levels: [level("a")],
      adopted: [],
    };
    const { clientScopeEpoch: _scope, ...unscoped } = accepted;
    expect(() => ownUiNavigationAdmissionV1(unscoped)).toThrow(/clientScopeEpoch/);
    expect(() =>
      ownUiNavigationAdmissionV1({
        ...accepted,
        levels: [{ ...level("a"), search: { z: 1, a: 2 } }],
      }),
    ).toThrow(/levels\[0\]\.search/);
    expect(() =>
      ownUiNavigationAdmissionV1({
        ...accepted,
        levels: [{ ...level("a"), search: { n: Number.NaN } }],
      }),
    ).toThrow(/search\.n/);
    expect(() =>
      ownUiNavigationAdmissionV1({ ...accepted, route: { ...accepted.route, routeId: null } }),
    ).toThrow(/routeId/);
    expect(() =>
      ownUiNavigationAdmissionV1({
        ...accepted,
        levels: [{ ...level("a"), frameId: uiRouteLevelFrameIdV1("b") }],
      }),
    ).toThrow(/identity.*frameId/);
    expect(() =>
      ownUiNavigationAdmissionV1({ ...accepted, levels: [level("a", { z: "1", a: "2" })] }),
    ).toThrow(/params/);
    expect(() =>
      ownUiNavigationAdmissionV1({ ...accepted, levels: [level("a"), level("a")] }),
    ).toThrow(/levels/);
    expect(() =>
      ownUiNavigationAdmissionV1({
        revision: 1,
        kind: "navigation-refused",
        epoch: 2,
        reason: "cancelled",
      }),
    ).toThrow(/reason/);
    expect(() =>
      ownUiDeliveryFrameV1({ ...levelOpenFor(level("tasks")), targetOccurrenceId: "tasks-root" }),
    ).toThrow(/identity.*navigation.target/);
    expect(() =>
      ownUiDeliveryFrameV1({
        ...levelOpenFor(level("tasks")),
        route: { ...open().route, routeId: null },
      }),
    ).toThrow(/navigation.target/);
    // A route-level open's frame address is derived from its target: free text, other params or a
    // dropped search are identity failures.
    expect(() =>
      ownUiDeliveryFrameV1({ ...levelOpenFor(level("tasks")), targetFrameId: "tasks-frame" }),
    ).toThrow(/identity at targetFrameId/);
    expect(() =>
      ownUiDeliveryFrameV1({
        ...levelOpenFor(level("tasks", { id: "7" })),
        targetFrameId: uiRouteLevelFrameAddressV1(level("tasks", { id: "8" })),
      }),
    ).toThrow(/identity at targetFrameId/);
    const searched = { ...level("tasks"), search: { q: "x" } };
    expect(() =>
      ownUiDeliveryFrameV1({
        ...levelOpenFor(searched),
        targetFrameId: uiRouteLevelFrameAddressV1(level("tasks")),
      }),
    ).toThrow(/identity at targetFrameId/);
    const { navigation: _omitted, ...s4Shape } = open();
    expect(() => ownUiDeliveryFrameV1(s4Shape)).toThrow(
      /KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY/,
    );
  });
});

describe("levelled navigation correlation", () => {
  const project = level("project", { id: "7" });
  const tasks = level("tasks", { id: "7" });
  const settings = level("settings", { id: "7" });
  const toTasks = destination("/projects/7/tasks", "tasks", [project, tasks]);
  const toSettings = destination("/projects/7/settings", "settings", [project, settings]);

  it("orders intents by epoch; a late or reordered older intent cannot revive", () => {
    const ledger = new UiNavigationCorrelationV1(home);
    expect(ledger.accept(intent(2, "/projects/7/tasks"), toTasks).admission.kind).toBe(
      "navigation-accepted",
    );
    expect(ledger.accept(intent(1, "/projects/7/settings"), toSettings).admission).toMatchObject({
      kind: "navigation-refused",
      epoch: 1,
      reason: "superseded",
    });
    expect(ledger.accept(intent(2, "/projects/7/settings"), toSettings).admission.kind).toBe(
      "navigation-refused",
    );
    expect(ledger.issue("udd1_old", { epoch: 1, routeId: "tasks" })).toEqual({
      kind: "refused",
      reason: "superseded",
    });
    expect(ledger.issue("udd1_t", { epoch: 2, routeId: "settings" })).toEqual({
      kind: "refused",
      reason: "target",
    });
    expect(ledger.issue("udd1_t", { epoch: 2, routeId: "tasks" })).toEqual({
      kind: "issued",
      epoch: 2,
      target: tasks,
    });
    expect(ledger.issue("udd1_t2", { epoch: 2, routeId: "tasks" })).toEqual({
      kind: "refused",
      reason: "target",
    });
    expect(ledger.epoch).toBe(2);
  });

  it("cancels only the current unconfirmed epoch, revoking issue and even empty receipts while keeping A", () => {
    const ledger = new UiNavigationCorrelationV1(home);
    ledger.accept(intent(1, "/projects/7/tasks"), { ...toTasks, releaseImageId: imageB });
    expect(ledger.cancel(2)).toBe(false);
    expect(ledger.cancel(1)).toBe(true);
    expect(ledger.epoch).toBe(1);
    expect(ledger.confirmed).toEqual(home);
    expect(ledger.issue("udd1_late", { epoch: 1, routeId: "tasks" })).toEqual({
      kind: "refused",
      reason: "superseded",
    });
    expect(ledger.receipt(receipt(1, "/projects/7/tasks", [], imageB))).toMatchObject({
      reason: "superseded",
    });
    expect(ledger.accept(intent(1, "/projects/7/tasks"), toTasks).admission).toMatchObject({
      reason: "superseded",
    });
    ledger.accept(intent(2, "/projects/7/settings"), toSettings);
    ledger.issue("udd1_s", { epoch: 2, routeId: "settings" });
    expect(ledger.cancel(1)).toBe(false);
    expect(ledger.isCurrent("udd1_s")).toBe(true);
    expect(ledger.cancel(2)).toBe(true);
    expect(ledger.isCurrent("udd1_s")).toBe(false);
    expect(ledger.settle("udd1_s", "complete")).toEqual({ kind: "refused", reason: "superseded" });
    expect(ledger.confirmed).toEqual(home);
    ledger.accept(intent(3, "/projects/7/tasks"), toTasks);
    expect(ledger.receipt(receipt(3, "/projects/7/tasks", [])).kind).toBe("route-confirmed");
    expect(ledger.cancel(3)).toBe(false);
  });

  it("adopts an in-flight delivery C needs on the same image and retires every other one", () => {
    const ledger = new UiNavigationCorrelationV1(home);
    ledger.accept(intent(1, "/projects/7/tasks"), toTasks);
    ledger.issue("udd1_p", { epoch: 1, routeId: "project" });
    ledger.issue("udd1_t", { epoch: 1, routeId: "tasks" });
    // Adoption is all-or-nothing: an unknown, retargeted or other-image adoption refuses C unchanged.
    expect(
      ledger.accept(intent(2, "/projects/7/settings", ["udd1_t"]), toSettings).admission,
    ).toMatchObject({ kind: "navigation-refused", reason: "adoption" });
    expect(
      ledger.accept(
        intent(2, "/projects/7/settings", ["udd1_p"]),
        destination("/projects/7/settings", "settings", [project, settings], imageB),
      ).admission,
    ).toMatchObject({ reason: "adoption" });
    // Same image, other host scope (a session change): the in-flight level reads another scope.
    expect(
      ledger.accept(
        intent(2, "/projects/7/settings", ["udd1_p"]),
        destination("/projects/7/settings", "settings", [project, settings], image, scopeB),
      ).admission,
    ).toMatchObject({ reason: "adoption" });
    expect(ledger.epoch).toBe(1);
    expect(ledger.isCurrent("udd1_t")).toBe(true);
    const accepted = ledger.accept(intent(2, "/projects/7/settings", ["udd1_p"]), toSettings);
    expect(accepted.admission).toMatchObject({ kind: "navigation-accepted", adopted: ["udd1_p"] });
    expect(accepted.retired).toEqual(["udd1_t"]);
    expect(ledger.isCurrent("udd1_p")).toBe(true);
    expect(ledger.isCurrent("udd1_t")).toBe(false);
    // The retired writer cannot complete; its adopted sibling now belongs to C.
    expect(ledger.settle("udd1_t", "complete")).toEqual({ kind: "refused", reason: "superseded" });
    expect(ledger.issue("udd1_p2", { epoch: 2, routeId: "project" })).toEqual({
      kind: "refused",
      reason: "target",
    });
    expect(ledger.issue("udd1_s", { epoch: 2, routeId: "settings" }).kind).toBe("issued");
    expect(ledger.settle("udd1_p", "complete")).toEqual({ kind: "settled", outcome: "complete" });
    expect(ledger.settle("udd1_s", "complete")).toEqual({ kind: "settled", outcome: "complete" });
    expect(ledger.receipt(receipt(2, "/projects/7/settings", ["udd1_p", "udd1_s"]))).toMatchObject({
      kind: "route-confirmed",
      epoch: 2,
      route: { url: { pathname: "/projects/7/settings" } },
    });
  });

  it("adopts a prior-epoch level that already settled complete and keeps it complete", () => {
    const ledger = new UiNavigationCorrelationV1(home);
    ledger.accept(intent(1, "/projects/7/tasks"), toTasks);
    ledger.issue("udd1_p", { epoch: 1, routeId: "project" });
    ledger.issue("udd1_t", { epoch: 1, routeId: "tasks" });
    // B's layout finishes before C's intent reaches the host.
    expect(ledger.settle("udd1_p", "complete")).toEqual({ kind: "settled", outcome: "complete" });
    expect(
      ledger.accept(
        intent(2, "/projects/7/settings", ["udd1_p"]),
        destination("/projects/7/settings", "settings", [project, settings], image, scopeB),
      ).admission,
    ).toMatchObject({ reason: "adoption" });
    const accepted = ledger.accept(intent(2, "/projects/7/settings", ["udd1_p"]), toSettings);
    expect(accepted.admission).toMatchObject({
      kind: "navigation-accepted",
      adopted: ["udd1_p"],
      clientScopeEpoch: scope,
    });
    expect(accepted.retired).toEqual(["udd1_t"]);
    expect(ledger.isCurrent("udd1_p")).toBe(true);
    expect(ledger.settle("udd1_p", "complete")).toEqual({ kind: "settled", outcome: "complete" });
    expect(ledger.issue("udd1_p2", { epoch: 2, routeId: "project" })).toEqual({
      kind: "refused",
      reason: "target",
    });
    ledger.issue("udd1_s", { epoch: 2, routeId: "settings" });
    ledger.settle("udd1_s", "complete");
    expect(ledger.receipt(receipt(2, "/projects/7/settings", ["udd1_p", "udd1_s"]))).toMatchObject({
      kind: "route-confirmed",
    });
    // A completed level that C did not adopt is dropped, not revived.
    expect(ledger.accept(intent(3, "/projects/7/tasks"), toTasks).retired).toEqual([]);
    expect(ledger.isCurrent("udd1_p")).toBe(false);
    expect(
      ledger.accept(intent(4, "/projects/7/tasks", ["udd1_p"]), toTasks).admission,
    ).toMatchObject({ reason: "adoption" });
  });

  it("bounds one level's issues per epoch, counting an adoption, and resets the budget on the next accept", () => {
    expect(UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1).toBe(4);
    const ledger = new UiNavigationCorrelationV1(home);
    ledger.accept(intent(1, "/projects/7/tasks"), toTasks);
    for (let n = 0; n < UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1; n++) {
      expect(ledger.issue(`udd1_t${n}`, { epoch: 1, routeId: "tasks" }).kind).toBe("issued");
      expect(ledger.settle(`udd1_t${n}`, n % 2 === 0 ? "superseded" : "released").kind).toBe(
        "settled",
      );
    }
    expect(ledger.issue("udd1_t9", { epoch: 1, routeId: "tasks" })).toEqual({
      kind: "refused",
      reason: "budget",
    });
    // Other levels keep their own budget; the refused issue left no entry behind.
    expect(ledger.issue("udd1_p", { epoch: 1, routeId: "project" }).kind).toBe("issued");
    expect(ledger.settle("udd1_t9", "complete")).toEqual({ kind: "refused", reason: "unknown" });
    // An adopted level has spent one issue in the new epoch; a fresh epoch starts every other level at zero.
    const next = ledger.accept(intent(2, "/projects/7/tasks", ["udd1_p"]), toTasks);
    expect(next.admission).toMatchObject({ kind: "navigation-accepted", adopted: ["udd1_p"] });
    ledger.settle("udd1_p", "released");
    for (let n = 1; n < UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1; n++) {
      expect(ledger.issue(`udd1_p${n}`, { epoch: 2, routeId: "project" }).kind).toBe("issued");
      ledger.settle(`udd1_p${n}`, "released");
    }
    expect(ledger.issue("udd1_p9", { epoch: 2, routeId: "project" })).toEqual({
      kind: "refused",
      reason: "budget",
    });
    expect(ledger.issue("udd1_t", { epoch: 2, routeId: "tasks" }).kind).toBe("issued");
  });

  it("confirms an epoch whose level was released and re-issued", () => {
    const ledger = new UiNavigationCorrelationV1(home);
    ledger.accept(intent(1, "/projects/7/tasks"), toTasks);
    ledger.issue("udd1_p", { epoch: 1, routeId: "project" });
    ledger.issue("udd1_t", { epoch: 1, routeId: "tasks" });
    ledger.settle("udd1_p", "complete");
    expect(ledger.settle("udd1_t", "released")).toEqual({ kind: "settled", outcome: "released" });
    expect(ledger.issue("udd1_t", { epoch: 1, routeId: "tasks" })).toEqual({
      kind: "refused",
      reason: "target",
    });
    expect(ledger.issue("udd1_t2", { epoch: 1, routeId: "tasks" }).kind).toBe("issued");
    expect(ledger.receipt(receipt(1, "/projects/7/tasks", ["udd1_p", "udd1_t2"]))).toMatchObject({
      reason: "incomplete",
    });
    ledger.settle("udd1_t2", "complete");
    expect(
      ledger.receipt(receipt(1, "/projects/7/tasks", ["udd1_p", "udd1_t", "udd1_t2"])),
    ).toMatchObject({ reason: "incomplete" });
    expect(ledger.receipt(receipt(1, "/projects/7/tasks", ["udd1_p", "udd1_t2"]))).toMatchObject({
      kind: "route-confirmed",
      epoch: 1,
      route: { url: { pathname: "/projects/7/tasks" } },
    });
  });

  it("B terminal proof, provisional settle, C intent, then a late B receipt keeps the confirmed route", () => {
    const ledger = new UiNavigationCorrelationV1(home);
    ledger.accept(intent(1, "/projects/7/tasks"), toTasks);
    ledger.issue("udd1_bp", { epoch: 1, routeId: "project" });
    ledger.issue("udd1_bt", { epoch: 1, routeId: "tasks" });
    expect(ledger.settle("udd1_bp", "complete")).toEqual({ kind: "settled", outcome: "complete" });
    expect(ledger.settle("udd1_bt", "complete")).toEqual({ kind: "settled", outcome: "complete" });
    // Host completion is provisional: the recovery target is still A.
    expect(ledger.confirmed).toEqual(home);
    ledger.accept(intent(2, "/projects/7/settings"), toSettings);
    expect(ledger.receipt(receipt(1, "/projects/7/tasks", ["udd1_bp", "udd1_bt"]))).toEqual({
      revision: 1,
      kind: "route-receipt-refused",
      epoch: 1,
      reason: "superseded",
    });
    expect(ledger.confirmed).toEqual(home);
    // C's own receipt must name exactly its complete deliveries, URL and image.
    ledger.issue("udd1_cs", { epoch: 2, routeId: "settings" });
    expect(ledger.receipt(receipt(2, "/projects/7/settings", ["udd1_cs"]))).toMatchObject({
      kind: "route-receipt-refused",
      reason: "incomplete",
    });
    ledger.settle("udd1_cs", "complete");
    expect(ledger.receipt(receipt(2, "/projects/7/tasks", ["udd1_cs"]))).toMatchObject({
      reason: "mismatch",
    });
    expect(ledger.receipt(receipt(2, "/projects/7/settings", ["udd1_cs"], imageB))).toMatchObject({
      reason: "mismatch",
    });
    expect(ledger.receipt(receipt(2, "/projects/7/settings", []))).toMatchObject({
      reason: "incomplete",
    });
    const confirmed = ledger.receipt(receipt(2, "/projects/7/settings", ["udd1_cs"]));
    expect(confirmed).toMatchObject({ kind: "route-confirmed", epoch: 2 });
    expect(ledger.receipt(receipt(2, "/projects/7/settings", ["udd1_cs"]))).toBe(confirmed);
    expect(ledger.confirmed).toEqual({
      url: { pathname: "/projects/7/settings", search: "" },
      releaseImageId: image,
      versionId: image,
    });
    // A named level that failed (released, not re-issued) makes the attempt incomplete; an
    // unnamed in-flight level does too.
    ledger.accept(intent(3, "/projects/7/tasks"), toTasks);
    ledger.issue("udd1_dp", { epoch: 3, routeId: "project" });
    ledger.issue("udd1_dt", { epoch: 3, routeId: "tasks" });
    ledger.settle("udd1_dp", "complete");
    expect(ledger.receipt(receipt(3, "/projects/7/tasks", ["udd1_dp"]))).toMatchObject({
      reason: "incomplete",
    });
    ledger.settle("udd1_dt", "released");
    expect(ledger.receipt(receipt(3, "/projects/7/tasks", ["udd1_dp", "udd1_dt"]))).toMatchObject({
      reason: "incomplete",
    });
    expect(ledger.confirmed.url.pathname).toBe("/projects/7/settings");
  });

  it("rejects a level delivery-open with the wrong route, image, target or epoch", () => {
    const admission = ownUiNavigationAdmissionV1({
      revision: 1,
      kind: "navigation-accepted",
      epoch: 2,
      releaseImageId: image,
      versionId: image,
      clientScopeEpoch: scope,
      route: { pathname: "/projects/7/tasks", search: "", routeId: "tasks" },
      levels: [project, tasks],
      adopted: [],
    }) as Extract<UiNavigationAdmissionV1, { kind: "navigation-accepted" }>;
    const levelOpen = (patch: Partial<UiDeliveryOpenV1> = {}): UiDeliveryOpenV1 => ({
      ...levelOpenFor(tasks),
      route: { pathname: "/projects/7/tasks", search: "", routeId: "tasks" },
      ...patch,
    });
    expect(() => checkUiNavigationOpenV1(levelOpen(), { admission, target: tasks })).not.toThrow();
    for (const [patch, field] of [
      [{ navigation: null }, "navigation.epoch"],
      [{ navigation: { epoch: 1, target: tasks } }, "navigation.epoch"],
      [{ releaseImageId: imageB }, "releaseImageId"],
      [{ clientScopeEpoch: scopeB }, "clientScopeEpoch"],
      [{ targetFrameId: uiRouteLevelFrameAddressV1(project) }, "navigation.target"],
      [{ route: { pathname: "/projects/7/settings", search: "", routeId: "settings" } }, "route"],
      [{ navigation: { epoch: 2, target: level("tasks", { id: "8" }) } }, "navigation.target"],
      [{ navigation: { epoch: 2, target: project } }, "navigation.target"],
    ] as const) {
      expect(() =>
        checkUiNavigationOpenV1(levelOpen(patch as Partial<UiDeliveryOpenV1>), {
          admission,
          target: tasks,
        }),
      ).toThrow(new RegExp(`identity at ${field.replace(".", "\\.")}$`, "u"));
    }
  });
});
