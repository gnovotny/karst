// Deliberately importless. The worker entry and the fs layer read this, so giving it
// a dependency pulls whatever that is into everything — importing `builtins/path` here
// to normalize `CWD` added a dozen cycle paths through the node subgraph. The
// normalization it was for lives in `normalizePath` instead, which anchors its
// resolve at "/" and so tolerates a relative value here.

export let CWD: string = "/";

export function setCWD(cwd: string) {
  CWD = cwd;
}
