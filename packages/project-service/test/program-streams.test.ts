import { describe, expect, it } from "vitest";

import { createProgramStreams } from "../src/program-streams.js";
import { sourceTargetHostFixture } from "./source-target-host-fixture.js";

describe("Program preview projection metadata", () => {
  it("notifies partial-to-complete transitions without changing material identity or saved history", async () => {
    const fixture = sourceTargetHostFixture();
    const saved = await fixture.service.create({
      programId: fixture.target.programId as never,
      files: [
        { path: fixture.path, source: "export default function Card() { return <b>Ready</b>; }\n" },
      ],
    });
    if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
    const notified: string[] = [];
    const streams = createProgramStreams({
      programs: fixture.service,
      newStreamId: () => "partial-preview",
      notify: ({ programId }) => notified.push(programId),
    });
    const begun = await streams.begin({
      programId: fixture.target.programId,
      expectedHead: saved.revision.revisionId,
    });
    if (!begun.ok) throw new Error(JSON.stringify(begun));
    const material = saved.revision.material;
    const partialProjectionId = `pcp1_b3:${"a".repeat(32)}`;
    const request = { streamId: begun.streamId, material, partialProjectionId };

    const first = await streams.candidate(request);
    expect(first).toMatchObject({ ok: true, kind: "applied", seq: 1 });
    expect(streams.active(fixture.target.programId)?.candidate).toMatchObject({
      partialProjectionId,
      material,
    });
    expect(await streams.candidate(request)).toEqual(first);
    expect(notified).toHaveLength(1);

    const nextProjectionId = `pcp1_b3:${"b".repeat(32)}`;
    const changed = await streams.candidate({ ...request, partialProjectionId: nextProjectionId });
    expect(changed).toMatchObject({ ...first, seq: 2 });
    expect(streams.active(fixture.target.programId)?.candidate?.partialProjectionId).toBe(
      nextProjectionId,
    );
    const complete = await streams.candidate({ streamId: begun.streamId, material });
    expect(complete).toMatchObject({ ...first, seq: 3 });
    expect(streams.active(fixture.target.programId)?.candidate).not.toHaveProperty(
      "partialProjectionId",
    );
    expect(notified).toHaveLength(3);
    expect(await fixture.service.history(fixture.target.programId)).toHaveLength(1);
    expect((await fixture.service.open(fixture.target.programId))?.head.revisionId).toBe(
      saved.revision.revisionId,
    );
    await streams.end({ streamId: begun.streamId, outcome: "abandoned" });
    expect(streams.active(fixture.target.programId)).toBeUndefined();
  });
});
