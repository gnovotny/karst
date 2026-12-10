export interface ProfileProjectSource {
  readonly path: string;
  readonly source: string;
}

export const SMALL_HASHING_PROFILE_ID = "small-module" as const;
export const SMALL_HASHING_PROFILE_FILE_COUNT = 1;
export const SMALL_HASHING_PROFILE_LINE_COUNT = 3;
export const SMALL_HASHING_PROFILE_SOURCE_BYTES = 47;

export const LARGE_PROFILE_FILE_COUNT = 100;
export const LARGE_PROFILE_LINES_PER_FILE = 500;
export const LARGE_PROFILE_TOTAL_LINES = LARGE_PROFILE_FILE_COUNT * LARGE_PROFILE_LINES_PER_FILE;
export const LARGE_PROFILE_SOURCE_BYTES = 1_850_487;

/**
 * The registered 100-file/50,000-line reconciler fixture, shared with the
 * end-to-end derive profiler so "largest project" has one exact recipe.
 */
export function largeProfileSources(base: ProfileProjectSource): readonly ProfileProjectSource[] {
  const acceptedLine = base.source.trimEnd();
  if (acceptedLine.includes("\n") || acceptedLine.includes("\r")) {
    throw new Error("performance fixture base declaration must occupy one line");
  }

  return Object.freeze(
    Array.from({ length: LARGE_PROFILE_FILE_COUNT }, (_, fileIndex) => {
      const lines = Array.from({ length: LARGE_PROFILE_LINES_PER_FILE }, (_, lineIndex) => {
        if (lineIndex === 0) {
          return fileIndex === 0
            ? acceptedLine
            : `export function perf_${String(fileIndex).padStart(3, "0")}() { return ${fileIndex}; }`;
        }
        return `// deterministic perf filler ${String(fileIndex).padStart(3, "0")}:${String(lineIndex).padStart(3, "0")}`;
      });
      return Object.freeze({
        path:
          fileIndex === 0 ? base.path : `app/perf/module-${String(fileIndex).padStart(3, "0")}.tsx`,
        source: `${lines.join("\n")}\n`,
      });
    }),
  );
}
