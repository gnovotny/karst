const { Buffer } = require("buffer");
const { createHash } = require("crypto");
const { check, report } = require("./common.cjs");

// The runtime's retained Buffer dependency patch supports the base64url identifiers the service process creates.
check("base64url recognized", () => Buffer.isEncoding("base64url"));
check("base64url encode", () => Buffer.from([251, 255]).toString("base64url"));
check("base64url encode slice", () => Buffer.from([0, 251, 255, 0]).toString("base64url", 1, 3));
check("base64url decode", () => [...Buffer.from("-_8", "base64url")]);
check("base64url length", () => Buffer.byteLength("-_8", "base64url"));
check("base64url write", () => {
  const buffer = Buffer.alloc(4);
  const written = buffer.write("-_8", 1, "base64url");
  return [written, [...buffer]];
});

// UTF-8 and base64 run on the platform's codecs (the same patch); node's results are the oracle.
const codes = (text) => Array.from(text, (char) => char.codePointAt(0));
/** Malformed UTF-8: one U+FFFD per maximal invalid subsequence, as the Encoding Standard has it. */
const MALFORMED = [
  [0xef, 0xbb, 0xbf, 0x41], // a BOM is kept
  [0xc0, 0x80],
  [0xc1, 0xbf],
  [0xe0, 0x80, 0x80],
  [0xf0, 0x80, 0x80, 0x80],
  [0xed, 0xa0, 0x80], // an encoded surrogate
  [0xed, 0xbf, 0xbf],
  [0xf4, 0x90, 0x80, 0x80], // past U+10FFFF
  [0xf4, 0x8f, 0xbf, 0xbf],
  [0xf5, 0x80],
  [0xff, 0xfe],
  [0x80, 0xbf],
  [0xe2, 0x82],
  [0xf0, 0x9f, 0x98],
  [0x41, 0xe2, 0x28, 0xa1],
  [0xf0, 0x9f, 0x98, 0x80, 0xc3],
];
check("utf8 decode of malformed input", () =>
  MALFORMED.map((bytes) => codes(Buffer.from(bytes).toString())),
);
check("utf8 decode of a range that cuts a character", () => {
  const buffer = Buffer.from("a€😀b");
  return [0, 1, 2, 3, 4, 5, 6].map((start) => codes(buffer.toString("utf8", start, start + 3)));
});
check("utf8 decode of random bytes", () => {
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const out = [];
  for (let n = 0; n < 400; n++) {
    const bytes = [];
    for (let i = random() * 12; i > 0; i--)
      bytes.push(Math.floor(random() * 256) | (0x80 * (random() < 0.6)));
    out.push(Buffer.from(bytes).toString("utf8"));
  }
  return createHash("sha256").update(JSON.stringify(out)).digest("hex");
});
check("utf8 decode of shared memory", () => {
  const shared = new Uint8Array(new SharedArrayBuffer(6));
  shared.set([0xe2, 0x82, 0xac, 0x41, 0xf0, 0x9f]);
  return codes(Buffer.from(shared.buffer).toString());
});
check("utf8 encode of lone surrogates", () => [...Buffer.from("a\ud800b\udc00😀\ud83d")]);
check("utf8 byteLength", () =>
  ["", "a", "é", "€", "😀", "\ud800", "\udc00a", "😀\ud83d"].map((text) => Buffer.byteLength(text)),
);
check("utf8 write writes no partial character", () =>
  [0, 1, 2, 3, 4, 5].map((room) => {
    const buffer = Buffer.alloc(6);
    return [buffer.write("a€😀", 1, room), [...buffer]];
  }),
);
check("utf8 write into shared memory", () => {
  const buffer = Buffer.from(new SharedArrayBuffer(5));
  return [buffer.write("a€b", 1), [...buffer]];
});
check("base64 encode", () =>
  [0, 1, 2, 3, 4, 5].map((length) => {
    const buffer = Buffer.from([0, 16, 131, 255, 251, 239, 190].slice(0, length));
    return [buffer.toString("base64"), buffer.toString("base64url"), buffer.toString("base64", 1)];
  }),
);
check("base64 encode of 1 MB", () => {
  const buffer = Buffer.alloc(1 << 20);
  for (let i = 0; i < buffer.length; i++) buffer[i] = (i * 31) ^ (i >> 8);
  return [
    createHash("sha256").update(buffer.toString("base64")).digest("hex"),
    createHash("sha256").update(buffer.toString("base64url", 3)).digest("hex"),
  ];
});
check("base64 decode", () =>
  [
    "YWJj",
    "YQ",
    "YR==",
    "YQ==YQ==",
    "Y",
    "YQ=",
    "YQ===",
    "YWJjZ",
    " Y W\nJ j\tZA== ",
    "-_8",
    "+/8",
    "-_+/",
    "YéQ",
    "",
  ].map((text) => [[...Buffer.from(text, "base64")], [...Buffer.from(text, "base64url")]]),
);
report();
