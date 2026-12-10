// Under an exhausted storage quota: a growing write is refused ENOSPC, synchronously and
// asynchronously, and the folder keeps committing writes that fit.
const fs = require("fs");

const root = "/workspace/.karst/outcomes/t10a-quota";
const out = {};
(async () => {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(`${root}/small.txt`, "small");
  const big = Buffer.alloc(200_000, 1);
  try {
    fs.writeFileSync(`${root}/big.bin`, big);
    out.sync = "written";
  } catch (error) {
    out.sync = error.code;
  }
  try {
    await fs.promises.writeFile(`${root}/big-async.bin`, big);
    out.async = "written";
  } catch (error) {
    out.async = error.code;
  }
  try {
    fs.appendFileSync(`${root}/small.txt`, big);
    out.append = "written";
  } catch (error) {
    out.append = error.code;
  }
  out.small = fs.readFileSync(`${root}/small.txt`, "utf8").slice(0, 16);
  fs.writeFileSync(`${root}/after.txt`, "fits");
  out.after = fs.readFileSync(`${root}/after.txt`, "utf8");
  process.stdout.write(`RESULT ${JSON.stringify(out)}\n`);
})().catch((error) => {
  process.stdout.write(`ERROR ${error?.stack ?? error}\n`);
  process.exitCode = 1;
});
