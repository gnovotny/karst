// Readers that overlap a replacing rename, on each mount kind a record directory lives on: a
// memory mount, a storage-backed folder and a cached storage-backed folder. No exclusion: each
// reader lists the directory, lstats the record and reads it while a writer keeps replacing it,
// as `atomic-store.ts` reads and publishes records. A reader must always see one whole record.
const fsp = require("fs").promises;

const DIRECTORIES = {
  memory: "/workspace/.karst/state/race",
  folder: "/workspace/.karst/outcomes/race",
  cached: "/workspace/.karst/state/library-extensions/race",
};
const PUBLICATIONS = 300;
const READERS = 4;

/** Record `version`: sizes vary, so a stale size or a partial read cannot parse. */
const record = (version) =>
  JSON.stringify({ version, pad: "x".repeat(2_000 + (version % 7) * 900) });

async function race(directory) {
  const path = `${directory}/record.json`;
  await fsp.mkdir(directory, { recursive: true });
  await fsp.writeFile(path, record(0));
  const failures = { missing: 0, unlisted: 0, empty: 0, malformed: 0, other: [] };
  let reads = 0;
  let done = false;
  const writer = (async () => {
    try {
      for (let version = 1; version <= PUBLICATIONS; version += 1) {
        const temporary = `${path}.${version}.tmp`;
        await fsp.writeFile(temporary, record(version));
        await fsp.rename(temporary, path);
      }
    } finally {
      done = true;
    }
  })();
  const reader = async () => {
    while (!done) {
      try {
        const names = await fsp.readdir(directory);
        if (!names.includes("record.json")) failures.unlisted += 1;
        await fsp.lstat(path);
        const bytes = await fsp.readFile(path);
        reads += 1;
        if (bytes.length === 0) failures.empty += 1;
        else {
          const value = JSON.parse(bytes.toString("utf8"));
          if (bytes.toString("utf8") !== record(value.version)) failures.malformed += 1;
        }
      } catch (error) {
        if (error?.code === "ENOENT") failures.missing += 1;
        else if (error instanceof SyntaxError) failures.malformed += 1;
        else if (failures.other.length < 5)
          failures.other.push(`${error?.code}: ${error?.message}`);
      }
    }
  };
  await Promise.all([writer, ...Array.from({ length: READERS }, reader)]);
  const final = JSON.parse(await fsp.readFile(path, "utf8")).version;
  return { reads, final, failures };
}

(async () => {
  const out = {};
  for (const [kind, directory] of Object.entries(DIRECTORIES)) out[kind] = await race(directory);
  process.stdout.write(`RESULT ${JSON.stringify(out)}\n`);
})().catch((error) => {
  process.stderr.write(`${error?.stack ?? error}\n`);
  process.exitCode = 1;
});
