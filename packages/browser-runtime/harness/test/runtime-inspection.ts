// Render the browser control response with the CLI status renderer.
import { renderProjectStatus } from "../../../cli/src/project/command-common.js";
import type { ProjectControlStatus } from "@karst/project-service";

export type RuntimeInspection =
  | { readonly ok: true; readonly service: "running"; readonly status: ProjectControlStatus }
  | { readonly ok: true; readonly service: "starting" }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** `{ ok, stdout }` as `karst inspect` prints it; a browser runtime answer other than `running` is not ok. */
export function inspectionOutput(answer: RuntimeInspection): {
  ok: boolean;
  stdout: string;
  answer: RuntimeInspection;
} {
  if (answer.ok && answer.service === "running") {
    return { ok: true, stdout: `${renderProjectStatus(answer.status).join("\n")}\n`, answer };
  }
  return { ok: false, stdout: "", answer };
}
