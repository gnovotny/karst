# Storage's signing key: copied-code provenance

Mechanics adapted from **better-auth** (MIT, © 2024–present Bereket Engida). The adapted file also carries an
inline header. The MIT license text is [LICENSE.better-auth](LICENSE.better-auth): better-auth's `LICENSE.md` at
tag `v1.6.23` (commit `9dfceee14021fc15a2fb93023f39635f25b0b5ba`), verbatim.

Source: `github.com/better-auth/better-auth` — **pinned by version + per-file content sha256, not commit**
(`opensrc` strips `.git`, so no commit is available). Resolved at execution via
`opensrc path better-auth/better-auth`: **better-auth 1.6.23** (`packages/better-auth/src/…`), hashed
2026-07-07. Upstream-diff discipline (Zag precedent): on a better-auth release, re-hash the cited source
files and flag any drift for re-review.

| our file | better-auth source | pin (version) | src sha256 | adaptation |
|---|---|---|---|---|
| [signing-key.ts](signing-key.ts) | crypto/index.ts | 1.6.23 | `e5218441…4270a6e0` | XChaCha20 envelope |
| [signing-key.ts](signing-key.ts) | plugins/jwt/utils.ts | 1.6.23 | `59bd4891…268f7983` | inject store+secret |

<!-- Full sha256 (re-hash to verify drift; `opensrc path better-auth/better-auth` → packages/better-auth/src/<path>):
crypto/index.ts              e5218441b5469146f076df47e5c342efc4780cb62935b244ac28c2a54270a6e0
plugins/jwt/utils.ts         59bd48910f5cba1b76799adaa4c442a69e23782fa3a59fab8abf66c4268f7983
-->
