// node:crypto's supported subset through node's own lib: hashes, HMAC, randomness checks and
// secret keys. node-worker runs it on its pure-JS binding; the rest of node:crypto refuses.
const crypto = require("crypto");
const { check, report } = require("./common.cjs");

const data = Buffer.from("The quick brown fox jumps over the lazy dog");
// A fixed Ed25519 key, for the refused key members.
const seed = Buffer.from("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "hex");
const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);

{
  for (const name of [
    "md5",
    "sha1",
    "sha224",
    "sha256",
    "sha384",
    "sha512",
    "sha512-256",
    "sha3-256",
    "ripemd160",
    "blake2b512",
    "SHA-256",
  ]) {
    check(`createHash ${name}`, () => crypto.createHash(name).update(data).digest("hex"));
    check(`createHmac ${name}`, () => crypto.createHmac(name, "key").update(data).digest("base64"));
  }
  check("createHash unknown", () => crypto.createHash("nope"));
  check("createHmac unknown", () => crypto.createHmac("nope", "key"));
  check("hash copy", () => {
    const hash = crypto.createHash("sha256").update("abc");
    const copy = hash.copy().update("def");
    return [hash.digest("hex"), copy.digest("hex")];
  });
  check("hash digest twice", () => {
    const hash = crypto.createHash("sha1").update(data);
    hash.digest();
    return hash.digest();
  });
  check("shake256 outputLength", () =>
    crypto.createHash("shake256", { outputLength: 48 }).update(data).digest("hex"),
  );
  check("sha256 outputLength", () => crypto.createHash("sha256", { outputLength: 16 }));
  check("crypto.hash", () => crypto.hash("sha1", data));
  check("hash stream", () => {
    const hash = crypto.createHash("sha512");
    hash.write("chunked ");
    hash.end("input");
    return hash.read().toString("hex");
  });
  check("timingSafeEqual", () => [
    crypto.timingSafeEqual(Buffer.from("ab"), Buffer.from("ab")),
    crypto.timingSafeEqual(Buffer.from("ab"), Buffer.from("ac")),
  ]);
  check("timingSafeEqual length", () =>
    crypto.timingSafeEqual(Buffer.from("a"), Buffer.from("ab")),
  );
  check("getHashes sha256", () => crypto.getHashes().includes("sha256"));
  check("secret key", () => {
    const key = crypto.createSecretKey(Buffer.from("secret"));
    return [key.type, key.symmetricKeySize, key.export().toString(), key.export({ format: "jwk" })];
  });

  check("KDF, asymmetric key, signature, cipher, ECDH and X.509 members", () => {
    const outcome = (run) => {
      try {
        run();
        return "ok";
      } catch (error) {
        return error.code;
      }
    };
    const privateKey = { key: pkcs8, format: "der", type: "pkcs8" };
    return [
      outcome(() => crypto.pbkdf2Sync("password", "salt", 1, 32, "sha256")),
      outcome(() => crypto.hkdfSync("sha256", "key", "salt", "info", 32)),
      outcome(() => crypto.scryptSync("password", "salt", 32)),
      outcome(() => crypto.generateKeyPairSync("ed25519")),
      outcome(() => crypto.createPrivateKey(privateKey)),
      outcome(() => crypto.createPublicKey(privateKey)),
      outcome(() => crypto.sign(null, data, privateKey)),
      outcome(() => crypto.verify(null, data, privateKey, Buffer.alloc(64))),
      outcome(() => crypto.createSign("sha256")),
      outcome(() => crypto.createCipheriv("aes-128-cbc", Buffer.alloc(16), Buffer.alloc(16))),
      outcome(() => crypto.createECDH("prime256v1")),
      outcome(() => new crypto.X509Certificate(Buffer.alloc(1))),
      outcome(() =>
        crypto
          .createSecretKey(Buffer.alloc(32))
          .toCryptoKey({ name: "HMAC", hash: "SHA-256" }, true, ["sign"]),
      ),
    ];
  });
  report();
}
