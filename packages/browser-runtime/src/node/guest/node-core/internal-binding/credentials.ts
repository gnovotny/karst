// `internalBinding('credentials')`: of `src/node_credentials.cc`, the one function a bundled
// `lib/` file reads, `getTempDir` (`lib/os.js`). Node's logic: the first non-empty of `TMPDIR`,
// `TMP`, `TEMP`, without a trailing slash; none gives `undefined`, and `os.tmpdir()` says `/tmp`.

export default {
  getTempDir(): string | undefined {
    const env = process.env;
    const dir = env.TMPDIR || env.TMP || env.TEMP;
    if (!dir) return undefined;
    return dir.length > 1 && dir.endsWith("/") ? dir.slice(0, -1) : dir;
  },
};
