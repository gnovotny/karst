// Vitest setup file for every project in the default and off-default lanes. Fresh project PGlite
// databases default to a per-user template root in the home directory
// (`packages/project-service/src/pglite-data-template.ts`); each test file instead gets its own
// temporary root, inherited by the project-service and worker children it starts, and removed after
// the file.
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const VARIABLE = "KARST_PGLITE_TEMPLATE_DIRECTORY";
const prior = process.env[VARIABLE];
const root = join(tmpdir(), `karst-pglite-templates-${String(process.pid)}-${randomUUID()}`);
process.env[VARIABLE] = root;

afterAll(async () => {
  if (prior === undefined) delete process.env[VARIABLE];
  else process.env[VARIABLE] = prior;
  await rm(root, { recursive: true, force: true });
});
