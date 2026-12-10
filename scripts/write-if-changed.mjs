import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Write `content` to `path` only when the bytes on disk differ, so an unchanged generator output fires no
 * file event. The write is a temp file plus rename, so a reader never sees a partial file. Returns whether
 * the file was written. Errors propagate as thrown; callers wrap them in their own refusal type.
 */
export function writeFileIfChanged(path, content) {
  const bytes = Buffer.from(content, "utf8");
  try {
    if (readFileSync(path).equals(bytes)) return false;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.${basename(path)}.tmp-${process.pid}`);
  try {
    writeFileSync(temp, bytes, { flag: "wx" });
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // already renamed or never created
    }
    throw error;
  }
  return true;
}
