const { check, checkAsync, report } = require("./common.cjs");
// S9
check("platform", () => process.platform);
check("os.platform", () => require("os").platform());
check("os.type", () => require("os").type());
check("pid is a positive integer", () => Number.isSafeInteger(process.pid) && process.pid > 0);
check("kill self signal 0", () => process.kill(process.pid, 0));
check("kill missing pid", () => process.kill(2 ** 22 + 12345, 0));
const selfSignal = checkAsync(
  "kill self SIGTERM reaches the listener",
  () =>
    new Promise((resolve) => {
      process.once("SIGTERM", (signal) => resolve(signal));
      process.kill(process.pid, "SIGTERM");
      setTimeout(() => resolve("not delivered"), 200);
    }),
);
// S8
const fs = require("fs");
const os = require("os");
const path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-require-"));
fs.writeFileSync(path.join(dir, "throws.js"), "exports.partial = 1; throw new Error('boom');");
check("require that threw, first", () => require(path.join(dir, "throws.js")));
check("require that threw, second", () => require(path.join(dir, "throws.js")));
// S13
check("async_hooks.createHook enable", () => {
  require("async_hooks")
    .createHook({ init() {} })
    .enable();
  return "enabled";
});
// os values Node derives from the environment and its fixed tables.
check("os.tmpdir from TMPDIR, TMP, TEMP", () => {
  const saved = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
  const answers = [];
  try {
    for (const [name, value] of [
      ["TMPDIR", "/scratch/"],
      ["TMPDIR", "/"],
      ["TMP", "/tmp-two"],
      ["TEMP", ""],
    ]) {
      for (const key of Object.keys(saved)) delete process.env[key];
      process.env[name] = value;
      answers.push(os.tmpdir());
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  return answers;
});
check("os.homedir from HOME", () => {
  const saved = process.env.HOME;
  process.env.HOME = "/home/conformance";
  try {
    return os.homedir();
  } finally {
    process.env.HOME = saved;
  }
});
check("os fixed values", () => [
  os.EOL,
  os.devNull,
  os.endianness(),
  Object.keys(os.constants),
  os.constants.signals.SIGTERM,
  os.constants.errno.ENOENT,
  os.constants.priority.PRIORITY_HIGH,
  Object.isFrozen(os.constants.signals),
  os.loadavg().length,
  os.cpus().length === os.availableParallelism(),
  os.totalmem() > 0 && os.freemem() > 0,
  typeof os.userInfo().username,
]);
// util members Karst's packages call (`karst/dist`: styleText). parseArgs has only a native
// caller (`karst eject`): Node parses, browser-node refuses it, coded.
check("util.styleText", () => {
  const util = require("util");
  for (const name of ["FORCE_COLOR", "NO_COLOR", "NODE_DISABLE_COLORS"]) delete process.env[name];
  return [
    util.styleText("red", "x"),
    util.styleText(["bold", "red"], "x", { validateStream: false }),
  ];
});
check("util.parseArgs", () => Object.keys(require("util").parseArgs({ args: [] })));
check("util.getSystemErrorName", () => {
  const util = require("util");
  return [
    util.getSystemErrorName(-2),
    util.getSystemErrorMessage(-2),
    util.getSystemErrorMap().size,
  ];
});
// util.deprecate goes through process.emitWarning: a 'warning' event with Node's name and code.
const deprecation = checkAsync(
  "util.deprecate warning event",
  () =>
    new Promise((resolve) => {
      process.once("warning", (w) => resolve([w.name, w.code, w.message]));
      require("util").deprecate(() => 1, "old api", "DEP0999")();
    }),
);
void Promise.all([selfSignal, deprecation]).then(report);
