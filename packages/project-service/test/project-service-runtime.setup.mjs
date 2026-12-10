import { ensureProjectServiceTestFixture } from "../../karst/scripts/prepare-project-service-test-fixture.mjs";

/** Build the installed runtime bytes, when their sources changed, before test modules load them. */
export default async function setupProjectServiceRuntime() {
  await ensureProjectServiceTestFixture();
}
