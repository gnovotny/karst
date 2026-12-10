// Port of pim-agent's `packages/web/src/files/FileIcon.ts` (MIT, `pim-agent-upstream/`): the
// name and extension table, its values mapped from the `griddy-icons` set to Helm's icons (Lucide's
// in `helm-icons.tsx`; the filled folders become Lucide's outlined ones). Groups Files never lists
// (it lists .ts, .tsx, .css and project assets) take the plain file icon rather than an icon of their own.

import type { HelmIconName } from "./helm-icons";
import { Languages } from "./file-languages";

const CODE = "file-code";
const TEXT = "file-text";
const FILE = "file";
const CONFIG = FILE;
const LOCK = "lock";
const SHELL = FILE;
const IMAGE = "file-image";
const GIT = "git-branch";
const SECRET = FILE;
const DOCKER = FILE;
const DATA = FILE;
const TABLE = FILE;
const ARCHIVE = FILE;

const BY_NAME: Readonly<Record<string, HelmIconName>> = {
  "bun.lockb": LOCK,
  "package-lock.json": LOCK,
  "pnpm-lock.yaml": LOCK,
  Dockerfile: DOCKER,
  "compose.yaml": DOCKER,
  "compose.yml": DOCKER,
  "docker-compose.yml": DOCKER,
  "docker-compose.yaml": DOCKER,
  ".dockerignore": DOCKER,
  ".gitignore": GIT,
  ".gitattributes": GIT,
  ".gitmodules": GIT,
  Makefile: SHELL,
  LICENSE: TEXT,
};

const BY_EXTENSION: Readonly<Record<string, HelmIconName>> = {
  zig: CODE,
  md: TEXT,
  mdx: TEXT,
  txt: TEXT,
  rst: TEXT,
  json: CONFIG,
  jsonc: CONFIG,
  json5: CONFIG,
  toml: CONFIG,
  yaml: CONFIG,
  yml: CONFIG,
  ini: CONFIG,
  xml: CONFIG,
  lock: LOCK,
  sh: SHELL,
  bash: SHELL,
  zsh: SHELL,
  fish: SHELL,
  ps1: SHELL,
  png: IMAGE,
  jpg: IMAGE,
  jpeg: IMAGE,
  gif: IMAGE,
  webp: IMAGE,
  svg: IMAGE,
  ico: IMAGE,
  avif: IMAGE,
  sql: DATA,
  sqlite: DATA,
  db: DATA,
  csv: TABLE,
  tsv: TABLE,
  zip: ARCHIVE,
  tar: ARCHIVE,
  gz: ARCHIVE,
  tgz: ARCHIVE,
  xz: ARCHIVE,
  "7z": ARCHIVE,
};

function file(name: string): HelmIconName {
  const exact = BY_NAME[name];
  if (exact !== undefined) {
    return exact;
  }
  if (name.startsWith(".env")) {
    return SECRET;
  }
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  return (
    BY_EXTENSION[extension] ??
    (/^\..*rc$/.test(name) ? CONFIG : Languages.fromPath(name) === undefined ? FILE : CODE)
  );
}

function folder(open: boolean): HelmIconName {
  return open ? "folder-open" : "folder";
}

export const FileIcon = { file, folder };
