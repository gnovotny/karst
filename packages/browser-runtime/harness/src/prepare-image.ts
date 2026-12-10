import { ensureImage, payloadSourceCommit, BROWSER_PAYLOAD_SOURCE_ENV } from "../../src/image";

/** The snapshot this Vitest process selected; every browser project's setup runs in that process. */
const RUN_SELECTION = Symbol.for("karst.browser-payload-source.run-selection");

/** Vitest project setup: image construction is a prerequisite, outside runtime case budgets. */
export default async function prepareImage(): Promise<void> {
  // The browser image builds its payload from the workspace source. One snapshot serves the whole run;
  // test workers inherit it, so concurrent source edits do not rebuild the image mid-run. A later
  // project's setup reuses this run's selection even if the workspace changed while the image built.
  // A selection inherited from outside the run must still be the current workspace: a run never tests
  // a stale payload.
  const run = globalThis as { [RUN_SELECTION]?: string };
  const inherited = process.env[BROWSER_PAYLOAD_SOURCE_ENV];
  let current: string;
  let origin: string;
  if (inherited !== undefined && inherited === run[RUN_SELECTION]) {
    current = inherited;
    origin = "selected earlier in this run";
  } else {
    delete process.env[BROWSER_PAYLOAD_SOURCE_ENV];
    current = (await payloadSourceCommit())!.commit;
    if (inherited !== undefined && inherited !== current) {
      throw new Error(
        `${BROWSER_PAYLOAD_SOURCE_ENV}=${inherited} is not the current workspace source ${current}; ` +
          `unset it to test the current source`,
      );
    }
    process.env[BROWSER_PAYLOAD_SOURCE_ENV] = current;
    run[RUN_SELECTION] = current;
    origin = inherited === undefined ? "snapshot" : "inherited, matches";
  }
  console.log(`browser runtime image: payload source ${current} (${origin})`);
  const started = performance.now();
  console.log("browser runtime image: preparing artifacts before tests");
  try {
    const { boot } = await ensureImage();
    console.log(
      `browser runtime image: ready ${boot.version} (${Math.round(performance.now() - started)}ms)`,
    );
  } catch (cause) {
    throw new Error("browser runtime image preparation failed before tests", { cause });
  }
}
