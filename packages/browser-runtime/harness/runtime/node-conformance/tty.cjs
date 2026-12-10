// node:tty where stdin, stdout and stderr are pipes, as both runs have them: no fd is a terminal,
// a stdio fd builds a WriteStream, any other fd fails ERR_TTY_INIT_FAILED (stage 1 §5, ruling 3).
// Colour support is computed from an explicit environment, as picocolors-style checks do.
const tty = require("tty");
const { check, report } = require("./common.cjs");
check("isatty", () => [0, 1, 2, 1000, -1, 1.5, "1"].map((fd) => tty.isatty(fd)));
check("WriteStream on stdout", () => {
  const stream = new tty.WriteStream(1);
  return [stream.isTTY, stream.columns, stream.rows, stream.writable];
});
check("WriteStream without new", () => tty.WriteStream(2) instanceof tty.WriteStream);
check("WriteStream on an fd that is not open", () => new tty.WriteStream(1000));
check("WriteStream on an invalid fd", () => new tty.WriteStream(-1));
check("colour support from the environment", () => {
  const { prototype } = tty.WriteStream;
  return [
    prototype.hasColors({}),
    prototype.getColorDepth({}),
    prototype.getColorDepth({ TERM: "xterm-256color" }),
    prototype.hasColors(256, { TERM: "xterm-256color" }),
    prototype.getColorDepth({ FORCE_COLOR: "1" }),
    prototype.getColorDepth({ TERM: "xterm-256color", NO_COLOR: "1" }),
    prototype.getColorDepth({ TERM: "dumb" }),
  ];
});
report();
