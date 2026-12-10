// After a stop and a reopen: what the first run wrote is present, and the left-behind lock is stale.
const fs = require("fs");
const lockfile = require("proper-lockfile");

const root = "/home/karstbox/.pi/t10a";
const out = {};
(async () => {
  out.files = {
    sync: fs.readFileSync(`${root}/sync.txt`, "utf8"),
    fd: fs.readFileSync(`${root}/fd.txt`, "utf8"),
    async: await fs.promises.readFile(`${root}/async.txt`, "utf8"),
    draft: fs.readFileSync("/workspace/.karst/outcomes/drafts/t10a.json", "utf8"),
    slot: fs.readFileSync("/workspace/.karst/outcomes/drafts/slot.json", "utf8"),
  };
  out.mtimes = Object.fromEntries(
    ["sync.txt", "fd.txt", "async.txt"].map((name) => [
      name,
      fs.statSync(`${root}/${name}`).mtimeMs,
    ]),
  );
  out.leftLockMtime = fs.statSync(`${root}/left.txt.lock`).mtimeMs;
  out.listing = fs.readdirSync(root).sort();
  out.nested = fs.statSync(`${root}/async-dir/nested`).isDirectory();
  const release = lockfile.lockSync(`${root}/left.txt`, { realpath: false, stale: 10_000 });
  out.staleLockTaken = true;
  release();
  out.leftLockGone = !fs.existsSync(`${root}/left.txt.lock`);
  fs.rmSync(root, { recursive: true });
  out.removed = !fs.existsSync(root);
  process.stdout.write(`RESULT ${JSON.stringify(out)}\n`);
})().catch((error) => {
  process.stdout.write(`ERROR ${error?.stack ?? error}\n`);
  process.exitCode = 1;
});
