/**
 * The write memberships of the source targets: which paths a program, project or
 * `application_write` edit may name and change.
 */
import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";
import { isCanonicalProjectModulePath } from "@karst/nf-core";
import type { ProgramId } from "./program-id.js";

/** The program text target's write membership (`program-source-target.ts` `allowsWrite`). */
export function programWritablePathV1(programId: ProgramId, path: string): boolean {
  return (
    path.startsWith(`karst-programs/${programId}/`) &&
    !path.split("/").some((part) => part === "." || part === ".." || part.length === 0) &&
    /\.tsx?$/u.test(path)
  );
}

/** The project text target's write membership: a canonical module under `src/`. */
export function projectNfWritablePathV1(path: string): boolean {
  return (
    path.startsWith("src/") &&
    !path.startsWith("karst-programs/") &&
    isPortableLogicalPath(path) &&
    isCanonicalProjectModulePath(path)
  );
}

/**
 * `application_write`'s write membership: any canonical
 * project module outside `karst-programs/`, not only `src/`, so a tag in `lib/` can be edited.
 */
export function applicationNfWritablePathV1(path: string): boolean {
  return (
    !path.startsWith("karst-programs/") &&
    isPortableLogicalPath(path) &&
    isCanonicalProjectModulePath(path)
  );
}
