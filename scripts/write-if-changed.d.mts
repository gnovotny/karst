/** Writes `content` to `path` (temp file plus rename) only when the bytes on disk differ; returns whether it wrote. */
export function writeFileIfChanged(path: string, content: string): boolean;
