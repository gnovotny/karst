const fs = require("fs");
const os = require("os");
const path = require("path");
const { check, checkAsync, report } = require("./common.cjs");
if (process.argv[2] === "fd-writer") {
  // A child that writes through an fd it never closes, then ends as `mode` says.
  const [, , , mode, file] = process.argv;
  fs.writeSync(fs.openSync(file, "w"), `${mode}-bytes`);
  if (mode === "exit") process.exit(0);
  if (mode === "kill") {
    process.stdout.write("written");
    setInterval(() => {}, 1000);
  }
  return;
}
const { spawn } = require("child_process");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "conformance-"));
const at = (name) => path.join(root, name);
void (async () => {
  fs.writeFileSync(at("a"), "one");
  // S2: path-level flags.
  check("writeFileSync wx on existing", () => fs.writeFileSync(at("a"), "two", { flag: "wx" }));
  check("content after wx", () => fs.readFileSync(at("a"), "utf8"));
  check("writeFileSync a appends", () => {
    fs.writeFileSync(at("a"), "+", { flag: "a" });
    return fs.readFileSync(at("a"), "utf8");
  });
  check("writeFileSync wx on new", () => {
    fs.writeFileSync(at("new"), "x", { flag: "wx" });
    return fs.readFileSync(at("new"), "utf8");
  });
  check("readFileSync flag r", () => fs.readFileSync(at("a"), { encoding: "utf8", flag: "r" }));
  check("readFileSync flag a+ missing creates", () =>
    fs.readFileSync(at("created"), { encoding: "utf8", flag: "a+" }),
  );
  await checkAsync("promises.writeFile wx on existing", () =>
    fs.promises.writeFile(at("a"), "two", { flag: "wx" }),
  );
  await checkAsync("promises.writeFile a appends", async () => {
    await fs.promises.writeFile(at("a"), "!", { flag: "a" });
    return fs.readFileSync(at("a"), "utf8");
  });
  check("appendFileSync wx-like ax on existing", () =>
    fs.appendFileSync(at("a"), "x", { flag: "ax" }),
  );
  // S4: identity and permissions.
  check("ino survives rename", () => {
    const before = fs.statSync(at("a")).ino;
    fs.renameSync(at("a"), at("b"));
    return fs.statSync(at("b")).ino === before;
  });
  check("ino differs for a new file at the old path", () => {
    const old = fs.statSync(at("b")).ino;
    fs.writeFileSync(at("a"), "x");
    return fs.statSync(at("a")).ino !== old;
  });
  check(
    "dev equal within a directory",
    () => fs.statSync(at("a")).dev === fs.statSync(at("b")).dev,
  );
  check("chmod sets mode", () => {
    fs.chmodSync(at("b"), 0o640);
    return (fs.statSync(at("b")).mode & 0o777).toString(8);
  });
  check("writeFile mode", () => {
    fs.writeFileSync(at("m"), "x", { mode: 0o600 });
    return (fs.statSync(at("m")).mode & 0o777).toString(8);
  });
  check("mkdir mode", () => {
    fs.mkdirSync(at("d700"), { mode: 0o700 });
    return (fs.statSync(at("d700")).mode & 0o777).toString(8);
  });
  check("openSync mode on create", () => {
    fs.closeSync(fs.openSync(at("o"), "wx", 0o600));
    return (fs.statSync(at("o")).mode & 0o777).toString(8);
  });
  check("fstat sees chmod", () => {
    const fd = fs.openSync(at("o"), "r");
    fs.fchmodSync(fd, 0o640);
    const mode = fs.fstatSync(fd).mode & 0o777;
    fs.closeSync(fd);
    return mode.toString(8);
  });
  check("default file mode", () => {
    fs.writeFileSync(at("plain"), "x");
    return (fs.statSync(at("plain")).mode & 0o777).toString(8);
  });
  check("default directory mode", () => {
    fs.mkdirSync(at("plaindir"));
    return (fs.statSync(at("plaindir")).mode & 0o777).toString(8);
  });
  check("chmod without mode", () => fs.chmodSync(at("plain")));
  check("copyFileSync keeps the source mode", () => {
    fs.copyFileSync(at("m"), at("m-copy"));
    return (fs.statSync(at("m-copy")).mode & 0o777).toString(8);
  });
  check("rewrite keeps ino", () => {
    const before = fs.statSync(at("plain")).ino;
    fs.writeFileSync(at("plain"), "y");
    return fs.statSync(at("plain")).ino === before;
  });
  check("birthtime stays on rewrite", () => {
    const before = fs.statSync(at("plain")).birthtimeMs;
    fs.writeFileSync(at("plain"), "z");
    return fs.statSync(at("plain")).birthtimeMs === before;
  });
  await checkAsync("ctime advances on write", async () => {
    const before = fs.statSync(at("b")).ctimeMs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    fs.writeFileSync(at("b"), "changed");
    return fs.statSync(at("b")).ctimeMs > before;
  });
  // S10: kind checks.
  fs.mkdirSync(at("dir"));
  check("unlinkSync on a directory", () => fs.unlinkSync(at("dir")));
  check("rmdirSync on a file", () => fs.rmdirSync(at("b")));
  check("file survives rmdirSync", () => fs.existsSync(at("b")));
  check("rmSync on a directory without recursive", () => fs.rmSync(at("dir")));
  check("copyFileSync onto a directory", () => fs.copyFileSync(at("b"), at("dir")));
  check("directory survives copyFileSync", () => fs.statSync(at("dir")).isDirectory());
  check("realpathSync of a missing path", () => fs.realpathSync(at("missing")));
  await checkAsync("promises.realpath of a missing path", () =>
    fs.promises.realpath(at("missing")),
  );
  // throwIfNoEntry: false answers undefined for a missing entry instead of throwing.
  check(
    "statSync throwIfNoEntry false on a missing path",
    () => typeof fs.statSync(at("missing"), { throwIfNoEntry: false }),
  );
  check(
    "lstatSync throwIfNoEntry false on a missing path",
    () => typeof fs.lstatSync(at("missing"), { throwIfNoEntry: false }),
  );
  check(
    "statSync throwIfNoEntry false through a file",
    () => typeof fs.statSync(path.join(at("b"), "x"), { throwIfNoEntry: false }),
  );
  await checkAsync(
    "promises.stat throwIfNoEntry false on a missing path",
    async () => typeof (await fs.promises.stat(at("missing"), { throwIfNoEntry: false })),
  );
  await checkAsync(
    "stat callback throwIfNoEntry false on a missing path",
    () =>
      new Promise((resolve) =>
        fs.stat(at("missing"), { throwIfNoEntry: false }, (error, stats) =>
          resolve([error?.code ?? null, typeof stats]),
        ),
      ),
  );
  // Whole-file reads and read streams by path.
  fs.writeFileSync(at("whole"), "0123456789");
  const readFileCallback = (...args) =>
    new Promise((resolve) =>
      fs.readFile(...args, (error, data) =>
        resolve(error ? [error.code, error.syscall] : [null, Buffer.isBuffer(data), String(data)]),
      ),
    );
  await checkAsync("readFile callback bytes", () => readFileCallback(at("whole")));
  await checkAsync("readFile callback encoding", () => readFileCallback(at("whole"), "latin1"));
  await checkAsync("readFile callback missing", () => readFileCallback(at("missing")));
  await checkAsync("readFile callback directory", () => readFileCallback(at("dir")));
  check("readFileSync directory", () => {
    try {
      return fs.readFileSync(at("dir"));
    } catch (error) {
      return [error.code, error.syscall, error.path];
    }
  });
  await checkAsync("promises.readFile utf8", () =>
    fs.promises.readFile(at("whole"), { encoding: "utf8" }),
  );
  await checkAsync("promises.readFile missing", () => fs.promises.readFile(at("missing")));
  await checkAsync("promises.readFile directory", () => fs.promises.readFile(at("dir")));
  await checkAsync("FileHandle.readFile from the handle's offset", async () => {
    const handle = await fs.promises.open(at("whole"), "r");
    try {
      await handle.read(Buffer.alloc(4), 0, 4, null);
      return [await handle.readFile("utf8"), await handle.readFile("utf8")];
    } finally {
      await handle.close();
    }
  });
  await checkAsync("FileHandle.readFile after close", async () => {
    const handle = await fs.promises.open(at("whole"), "r");
    await handle.close();
    return handle.readFile();
  });
  const readStream = (...args) =>
    new Promise((resolve) => {
      const chunks = [];
      const events = [];
      const stream = fs.createReadStream(...args);
      stream.on("open", (fd) => events.push(`open ${typeof fd}`));
      stream.on("data", (chunk) => chunks.push(String(chunk)));
      stream.on("error", (error) => resolve([error.code, error.syscall]));
      stream.on("close", () => resolve([events, chunks, stream.bytesRead]));
    });
  await checkAsync("createReadStream whole", () => readStream(at("whole")));
  await checkAsync("createReadStream range and highWaterMark", () =>
    readStream(at("whole"), { start: 2, end: 8, highWaterMark: 3 }),
  );
  await checkAsync("createReadStream encoding", () => readStream(at("whole"), "hex"));
  await checkAsync("createReadStream missing", () => readStream(at("missing")));
  await checkAsync("createReadStream directory", () => readStream(at("dir")));
  // Whole-file writes by path.
  const writeFileCallback = (...args) =>
    new Promise((resolve) =>
      fs.writeFile(...args, (error) =>
        resolve(error ? [error.code, error.syscall] : fs.readFileSync(args[0], "latin1")),
      ),
    );
  await checkAsync("writeFile callback string", () => writeFileCallback(at("w1"), "héllo"));
  await checkAsync("writeFile callback encoding and mode", async () => [
    await writeFileCallback(at("w2"), "68656c6c6f", { encoding: "hex", mode: 0o600 }),
    (fs.statSync(at("w2")).mode & 0o777).toString(8),
  ]);
  await checkAsync("writeFile callback directory", () => writeFileCallback(at("dir"), "x"));
  await checkAsync("writeFile callback missing parent", () =>
    writeFileCallback(at("missing/x"), "x"),
  );
  await checkAsync("promises.writeFile bytes", async () => {
    await fs.promises.writeFile(at("w3"), Buffer.from("bytes"));
    return fs.readFileSync(at("w3"), "utf8");
  });
  await checkAsync("promises.writeFile replaces", async () => {
    await fs.promises.writeFile(at("w3"), "ab");
    return fs.readFileSync(at("w3"), "utf8");
  });
  await checkAsync("promises.writeFile directory", () => fs.promises.writeFile(at("dir"), "x"));
  check("writeFileSync mode", () => {
    fs.writeFileSync(at("w4"), "x", { mode: 0o640 });
    return (fs.statSync(at("w4")).mode & 0o777).toString(8);
  });
  // An existing directory, a mount root in node-worker (/conformance, /tmp, /) included.
  check("mkdirSync of the working directory", () => fs.mkdirSync(process.cwd()));
  check("mkdirSync recursive of the working directory", () =>
    fs.mkdirSync(process.cwd(), { recursive: true }),
  );
  check("mkdirSync of os.tmpdir()", () => fs.mkdirSync(os.tmpdir()));
  await checkAsync("promises.mkdir of /", () => fs.promises.mkdir("/"));
  await checkAsync("promises.mkdir recursive of /", () =>
    fs.promises.mkdir("/", { recursive: true }),
  );
  // Whole-file calls given an open fd work at its position and leave it open.
  check("readFileSync fd reads from its position", () => {
    fs.writeFileSync(at("fdw"), "0123456789");
    const fd = fs.openSync(at("fdw"), "r+");
    fs.readSync(fd, Buffer.alloc(3));
    try {
      return [fs.readFileSync(fd, "utf8"), fs.readFileSync(fd, "utf8")];
    } finally {
      fs.closeSync(fd);
    }
  });
  check("writeFileSync fd writes at its position", () => {
    fs.writeFileSync(at("fdw"), "0123456789");
    const fd = fs.openSync(at("fdw"), "r+");
    fs.readSync(fd, Buffer.alloc(3));
    fs.writeFileSync(fd, "AB");
    fs.writeFileSync(fd, Buffer.from("CD"), { flag: "w" });
    fs.closeSync(fd);
    return fs.readFileSync(at("fdw"), "utf8");
  });
  check("writeFileSync and appendFileSync on an append fd", () => {
    fs.writeFileSync(at("fdw"), "0123456789");
    const fd = fs.openSync(at("fdw"), "a");
    fs.writeFileSync(fd, "X");
    fs.appendFileSync(fd, "Y", "utf8");
    fs.closeSync(fd);
    return fs.readFileSync(at("fdw"), "utf8");
  });
  check("openSync w then writeFileSync fd twice", () => {
    const fd = fs.openSync(at("fdw"), "w");
    fs.writeFileSync(fd, "ab");
    fs.writeFileSync(fd, "cd");
    fs.closeSync(fd);
    return fs.readFileSync(at("fdw"), "utf8");
  });
  check("writeFileSync to a read-only fd", () => {
    const fd = fs.openSync(at("fdw"), "r");
    try {
      fs.writeFileSync(fd, "z");
    } finally {
      fs.closeSync(fd);
    }
  });
  check("readFileSync of a closed fd", () => {
    const fd = fs.openSync(at("fdw"), "r");
    fs.closeSync(fd);
    return fs.readFileSync(fd);
  });
  await checkAsync(
    "readFile fd callback",
    () =>
      new Promise((resolve) => {
        fs.writeFileSync(at("fdw"), "0123456789");
        const fd = fs.openSync(at("fdw"), "r");
        fs.readSync(fd, Buffer.alloc(4));
        fs.readFile(fd, "utf8", (error, data) => {
          fs.closeSync(fd);
          resolve([error, data]);
        });
      }),
  );
  await checkAsync(
    "writeFile and appendFile fd callbacks",
    () =>
      new Promise((resolve) => {
        fs.writeFileSync(at("fdw"), "0123456789");
        const fd = fs.openSync(at("fdw"), "r+");
        fs.writeFile(fd, "ab", (error) =>
          fs.appendFile(fd, Buffer.from("cd"), { encoding: "utf8" }, (error2) => {
            fs.closeSync(fd);
            resolve([error, error2, fs.readFileSync(at("fdw"), "utf8")]);
          }),
        );
      }),
  );
  await checkAsync("promises.readFile of a number", () => fs.promises.readFile(0));
  // fchmod on a closed fd refuses; it never resolves to another path.
  check("fchmodSync on a closed fd", () => {
    const fd = fs.openSync(at("a"), "r");
    fs.closeSync(fd);
    const before = fs.statSync(root).mode;
    let code;
    try {
      fs.fchmodSync(fd, 0o600);
    } catch (error) {
      code = error.code;
    }
    return [code, fs.statSync(root).mode === before];
  });
  // A bigint position of -1n means the current position, as -1 does.
  check("readSync at position -1n", () => {
    fs.writeFileSync(at("pos"), "abc");
    const fd = fs.openSync(at("pos"), "r");
    const buffer = Buffer.alloc(3);
    const read = fs.readSync(fd, buffer, 0, 3, -1n);
    fs.closeSync(fd);
    return [read, buffer.toString()];
  });
  // writeFile validates its options before writing anything.
  check("writeFileSync with a negative mode", () =>
    fs.writeFileSync(at("bad-mode"), "x", { mode: -1 }),
  );
  check("writeFileSync of a Buffer with an unknown encoding", () =>
    fs.writeFileSync(at("bad-encoding"), Buffer.from("x"), { encoding: "nope" }),
  );
  check("bad writes left no file", () => [
    fs.existsSync(at("bad-mode")),
    fs.existsSync(at("bad-encoding")),
  ]);
  // File watching: Node starts each watcher; browser-node refuses each member, coded.
  check("watch, watchFile, unwatchFile and promises.watch", () => {
    fs.mkdirSync(at("watched"));
    const outcome = (start) => {
      try {
        start();
        return "started";
      } catch (error) {
        return error.code;
      }
    };
    return [
      outcome(() => fs.watch(at("watched")).close()),
      outcome(() => fs.watchFile(at("a"), () => {})),
      outcome(() => fs.unwatchFile(at("a"))),
      // The iterator is never advanced, so Node opens no watcher.
      outcome(() => fs.promises.watch(at("watched"))),
    ];
  });
  await checkAsync(
    "copyFile with COPYFILE_FICLONE_FORCE reports through its callback",
    () =>
      new Promise((resolve) => {
        try {
          fs.copyFile(at("a"), at("clone"), fs.constants.COPYFILE_FICLONE_FORCE, (error) =>
            resolve(["callback", error?.code]),
          );
        } catch (error) {
          resolve(["thrown", error.code]);
        }
      }),
  );
  // A trailing slash names a directory: a file answers ENOTDIR, a link to a directory is followed.
  fs.mkdirSync(at("slash-dir"));
  fs.writeFileSync(at("slash-file"), "x");
  fs.symlinkSync(at("slash-dir"), at("slash-link"));
  check("statSync of a file with a trailing slash", () => fs.statSync(at("slash-file") + "/"));
  check("lstatSync of a file with a trailing slash", () => fs.lstatSync(at("slash-file") + "/"));
  check("statSync of a file with a trailing slash, throwIfNoEntry false", () =>
    fs.statSync(at("slash-file") + "/", { throwIfNoEntry: false }) === undefined
      ? "undefined"
      : "stats",
  );
  check("lstatSync of a link to a directory with a trailing slash", () =>
    fs.lstatSync(at("slash-link") + "/").isDirectory(),
  );
  await checkAsync("promises.stat of a file with a trailing slash", () =>
    fs.promises.stat(at("slash-file") + "/"),
  );
  // cp honours dereference, verbatimSymlinks and preserveTimestamps, sync and async.
  fs.mkdirSync(at("cp-src"));
  fs.writeFileSync(at("cp-src/f"), "file");
  fs.utimesSync(at("cp-src/f"), 1_000, 2_000);
  fs.symlinkSync("f", at("cp-src/l"));
  const copied = (dir) => [
    fs.lstatSync(path.join(dir, "l")).isSymbolicLink()
      ? fs.readlinkSync(path.join(dir, "l")).replace(root, "<root>")
      : "file",
    fs.statSync(path.join(dir, "f")).mtimeMs === 2_000_000,
  ];
  check("cpSync of a tree with a relative link", () => {
    fs.cpSync(at("cp-src"), at("cp-plain"), { recursive: true });
    return copied(at("cp-plain"));
  });
  check("cpSync verbatimSymlinks and preserveTimestamps", () => {
    fs.cpSync(at("cp-src"), at("cp-verbatim"), {
      recursive: true,
      verbatimSymlinks: true,
      preserveTimestamps: true,
    });
    return copied(at("cp-verbatim"));
  });
  check("cpSync over an existing file with preserveTimestamps", () => {
    fs.writeFileSync(at("cp-over"), "old");
    fs.cpSync(at("cp-src/f"), at("cp-over"), { preserveTimestamps: true });
    return [
      fs.readFileSync(at("cp-over"), "utf8"),
      fs.statSync(at("cp-over")).mtimeMs === 2_000_000,
    ];
  });
  await checkAsync("promises.cp verbatimSymlinks and preserveTimestamps", async () => {
    await fs.promises.cp(at("cp-src"), at("cp-async"), {
      recursive: true,
      verbatimSymlinks: true,
      preserveTimestamps: true,
    });
    return copied(at("cp-async"));
  });
  // Node 26's native cpSync directory copy keeps a nested link with dereference; its JS paths
  // (promises.cp, cpSync with a filter) copy the file, as documented. node-worker copies the file.
  await checkAsync("promises.cp dereference", async () => {
    await fs.promises.cp(at("cp-src"), at("cp-deref"), { recursive: true, dereference: true });
    return copied(at("cp-deref"))[0];
  });
  // appendFile creates a missing file with the mode it is given.
  check("appendFileSync with a mode creates the file with it", () => {
    fs.appendFileSync(at("append-mode"), "x", { mode: 0o600 });
    fs.appendFileSync(at("append-mode"), "y", { mode: 0o644 });
    const stat = fs.statSync(at("append-mode"));
    return [stat.mode & 0o777, fs.readFileSync(at("append-mode"), "utf8")];
  });
  await checkAsync("promises.appendFile with a mode creates the file with it", async () => {
    await fs.promises.appendFile(at("append-mode-async"), "x", { mode: 0o600 });
    return (await fs.promises.stat(at("append-mode-async"))).mode & 0o777;
  });
  // lutimes changes the link's own times; node-worker keeps none on a link and refuses.
  check("lutimesSync on a link", () => {
    fs.lutimesSync(at("slash-link"), 1_000, 2_000);
    return fs.lstatSync(at("slash-link")).mtimeMs;
  });
  check("lutimesSync on a file", () => {
    fs.lutimesSync(at("slash-file"), 1_000, 2_000);
    return fs.statSync(at("slash-file")).mtimeMs;
  });
  // O_DIRECTORY needs a directory; O_NOFOLLOW refuses a link in the last component.
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_CREAT, O_EXCL, O_WRONLY } = fs.constants;
  check("openSync O_DIRECTORY on a file", () =>
    fs.openSync(at("slash-file"), O_RDONLY | O_DIRECTORY),
  );
  check("openSync O_NOFOLLOW on a link", () => {
    fs.symlinkSync(at("slash-file"), at("file-link"));
    return fs.openSync(at("file-link"), O_RDONLY | O_NOFOLLOW);
  });
  // An exclusive create refuses any existing entry, a dangling link included, before O_NOFOLLOW.
  check("openSync O_CREAT|O_EXCL|O_NOFOLLOW on a link and on a dangling link", () =>
    [at("file-link"), at("dangling-excl-link")].map((path, index) => {
      if (index === 1) fs.symlinkSync(at("dangling-excl-target"), path);
      try {
        fs.closeSync(fs.openSync(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600));
        return "opened";
      } catch (error) {
        return error.code;
      }
    }),
  );
  check("openSync O_NOFOLLOW on a file, and O_CREAT of a new one", () => {
    const fds = [
      fs.openSync(at("slash-file"), O_RDONLY | O_NOFOLLOW),
      fs.openSync(at("nofollow-new"), O_WRONLY | O_CREAT | O_NOFOLLOW),
    ];
    fds.forEach((fd) => fs.closeSync(fd));
    return fs.existsSync(at("nofollow-new"));
  });
  await checkAsync("promises.open O_NOFOLLOW on a link", () =>
    fs.promises.open(at("file-link"), O_RDONLY | O_NOFOLLOW),
  );
  // fchmod changes the open file, wherever a rename in this process moved it.
  check("fchmodSync after the file was renamed", () => {
    fs.writeFileSync(at("moving"), "x", { mode: 0o644 });
    const fd = fs.openSync(at("moving"), "r");
    fs.renameSync(at("moving"), at("moved"));
    fs.writeFileSync(at("moving"), "new", { mode: 0o644 });
    fs.fchmodSync(fd, 0o600);
    fs.closeSync(fd);
    return [fs.statSync(at("moved")).mode & 0o777, fs.statSync(at("moving")).mode & 0o777];
  });
  // Recursive readdir descends into a link that names a directory; a dangling link is listed.
  fs.mkdirSync(at("rd/real/sub"), { recursive: true });
  fs.writeFileSync(at("rd/real/sub/f"), "x");
  fs.symlinkSync("real", at("rd/l"));
  fs.symlinkSync("missing", at("rd/dangling"));
  check("readdirSync recursive through a link to a directory", () =>
    fs.readdirSync(at("rd"), { recursive: true }).sort(),
  );
  await checkAsync("promises.readdir recursive withFileTypes through a link", async () =>
    (await fs.promises.readdir(at("rd"), { recursive: true, withFileTypes: true }))
      .map((d) => `${path.relative(root, d.parentPath)}|${d.name}|${d.isSymbolicLink()}`)
      .sort(),
  );
  // readFile with a signal goes through Node's file job: a directory fails at the read.
  await checkAsync("promises.readFile of a directory with a signal", () =>
    fs.promises.readFile(at("rd"), { signal: new AbortController().signal }).catch((error) => {
      throw Object.assign(new Error(error.syscall), { code: `${error.code} ${error.syscall}` });
    }),
  );
  await checkAsync("promises.writeFile wx with a signal over an existing file", () =>
    fs.promises.writeFile(at("rd/real/sub/f"), "y", {
      flag: "wx",
      signal: new AbortController().signal,
    }),
  );
  // A read's bytes are the caller's: changing them changes nothing in the file.
  check("mutating read bytes leaves the file", () => {
    fs.writeFileSync(at("owned"), "abcdef");
    fs.readFileSync(at("owned")).fill(0x7a);
    const fd = fs.openSync(at("owned"), "r");
    const part = Buffer.alloc(3);
    fs.readSync(fd, part, 0, 3, 1);
    part.fill(0x79);
    fs.closeSync(fd);
    return fs.readFileSync(at("owned"), "utf8");
  });
  await checkAsync("mutating async read bytes leaves the file", async () => {
    (await fs.promises.readFile(at("owned"))).fill(0x78);
    return fs.promises.readFile(at("owned"), "utf8");
  });
  // Bytes written through an fd the process never closed are in the file once it is gone.
  for (const mode of ["exit", "return", "kill"]) {
    await checkAsync(
      `fd write survives a child that ends by ${mode}`,
      () =>
        new Promise((resolve) => {
          const file = at(`fd-${mode}`);
          const child = spawn(process.execPath, [__filename, "fd-writer", mode, file], {
            stdio: ["ignore", "pipe", "ignore"],
          });
          child.stdout.once("data", () => child.kill("SIGKILL"));
          child.on("exit", (code, signal) =>
            resolve(`${code} ${signal} ${fs.readFileSync(file, "utf8")}`),
          );
        }),
    );
  }
  report();
})();
