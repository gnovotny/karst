// @ts-ignore
import crypto from "node-core:crypto";
import { unavailableMember } from "./unavailable-builtin";

// Upstream node:crypto over a pure-JS binding (node-core/internal-binding/
// crypto.ts): hashes, HMAC, randomness, timingSafeEqual, secret keys and async
// Argon2. `crypto.subtle` is the browser's own and can't import or export node
// KeyObjects. The other KDFs, asymmetric keys, signatures, ciphers, Diffie-Hellman/
// ECDH, X.509, KEM and MACs are cut from the build (`CUT` in
// scripts/browser-node-build-options.mjs) and refuse with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE
// `member-unavailable`; no browser path calls them. The members below live in
// a module that stays (keys.js) or carry an internal name, so they are replaced
// here.
Object.assign(crypto, {
  createPrivateKey: unavailableMember("crypto.createPrivateKey"),
  createPublicKey: unavailableMember("crypto.createPublicKey"),
  sign: unavailableMember("crypto.sign"),
  verify: unavailableMember("crypto.verify"),
});
crypto.KeyObject.prototype.toCryptoKey = unavailableMember("crypto.KeyObject.toCryptoKey");
export default crypto as typeof import("node:crypto");
