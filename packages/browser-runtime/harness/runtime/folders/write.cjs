// First run on the storage-backed folders: sync, fd and async writes under .pi and outcomes, and
// proper-lockfile's locks (mkdir, stat, utimes), as Pi takes them.
const fs = require("fs");
const lockfile = require("proper-lockfile");

const root = "/home/karstbox/.pi/t10a";
const out = {};
(async () => {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${root}/sync.txt`, "sync bytes", { encoding: "utf-8", mode: 0o600 });
  fs.appendFileSync(`${root}/sync.txt`, " appended");
  const fd = fs.openSync(`${root}/fd.txt`, "wx");
  fs.writeSync(fd, "fd ");
  fs.writeSync(fd, "bytes");
  fs.closeSync(fd);
  await fs.promises.writeFile(`${root}/async.txt`, "async bytes");
  await fs.promises.mkdir(`${root}/async-dir/nested`, { recursive: true });
  fs.mkdirSync("/workspace/.karst/outcomes/drafts", { recursive: true });
  fs.writeFileSync("/workspace/.karst/outcomes/drafts/t10a.json", '{"draft":true}');
  // An authoring state slot (FsSlottedEnvelopeStore): created by a temporary file opened "w",
  // fsync and rename, then rewritten in place: open "w" over the longer record, write, fsync.
  const created = await fs.promises.open("/workspace/.karst/outcomes/drafts/slot.json.tmp", "w");
  await created.writeFile("an older, longer slot record");
  await created.sync();
  await created.close();
  await fs.promises.rename(
    "/workspace/.karst/outcomes/drafts/slot.json.tmp",
    "/workspace/.karst/outcomes/drafts/slot.json",
  );
  const slot = await fs.promises.open("/workspace/.karst/outcomes/drafts/slot.json", "w");
  await slot.writeFile("newer slot");
  await slot.sync();
  await slot.close();
  out.outcomesParent = fs.statSync("/workspace/.karst").isDirectory();

  // Synchronous lock: mkdir, then the mtime-precision probe (utimes + stat).
  const release = lockfile.lockSync(`${root}/sync.txt`, { realpath: false });
  out.lockedSync = lockfile.checkSync(`${root}/sync.txt`, { realpath: false });
  release();
  out.unlockedSync = !fs.existsSync(`${root}/sync.txt.lock`);

  // Asynchronous lock with refreshes: each refresh stats the lock (its mtime must be the one it set)
  // and sets a new time with utimes; a time it did not set is a compromised lock.
  let compromised = null;
  const releaseAsync = await lockfile.lock(`${root}/async.txt`, {
    realpath: false,
    update: 1000,
    stale: 5000,
    onCompromised: (error) => {
      compromised = String(error?.message ?? error);
    },
  });
  const first = fs.statSync(`${root}/async.txt.lock`).mtimeMs;
  await new Promise((resolve) => setTimeout(resolve, 2600));
  const refreshed = fs.statSync(`${root}/async.txt.lock`).mtimeMs;
  out.asyncLock = {
    refreshedMs: refreshed - first,
    compromised,
    held: await lockfile.check(`${root}/async.txt`, { realpath: false }),
  };
  await releaseAsync();
  out.asyncUnlocked = !fs.existsSync(`${root}/async.txt.lock`);

  // A lock a killed holder left behind, a minute old: the next runtime must find it stale.
  fs.mkdirSync(`${root}/left.txt.lock`);
  const old = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
  fs.utimesSync(`${root}/left.txt.lock`, old, old);
  out.leftLockMtime = fs.statSync(`${root}/left.txt.lock`).mtimeMs;
  out.expectedLeftLockMtime = old.getTime();

  out.mtimes = Object.fromEntries(
    ["sync.txt", "fd.txt", "async.txt"].map((name) => [
      name,
      fs.statSync(`${root}/${name}`).mtimeMs,
    ]),
  );
  out.listing = fs.readdirSync(root).sort();
  process.stdout.write(`RESULT ${JSON.stringify(out)}\n`);
})().catch((error) => {
  process.stdout.write(`ERROR ${error?.stack ?? error}\n`);
  process.exitCode = 1;
});
