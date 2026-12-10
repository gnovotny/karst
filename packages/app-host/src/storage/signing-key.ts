// Storage's signing key: what signs and verifies upload grants, and its encryption at rest.
// Adapted from better-auth 1.6.23 (MIT, license text in LICENSE.better-auth): plugins/jwt/utils.ts
// for key generation and export, crypto/index.ts for the versioned envelope. See PROVENANCE.md.
import { randomToken, sha256, xchacha20poly1305Open, xchacha20poly1305Seal } from "@karst/crypto";
import { exportJWK, generateKeyPair, importJWK, type CryptoKey } from "jose";

export type KeyAlg = "EdDSA" | "ES256";

export interface JwkRow {
  /** The grant's `kid`. */
  readonly id: string;
  readonly alg: KeyAlg;
  /** JSON JWK, public members only. */
  readonly publicKey: string;
  /** The private JSON JWK, in the envelope below. */
  readonly privateKey: string;
  readonly createdAt: number;
  readonly expiresAt: number | null;
}

const ENVELOPE_VERSION = "1";
const NONCE_BYTES = 24; // XChaCha20 nonce

const envelopeKey = (secret: string): Uint8Array => sha256(secret);

/** `$trl$<version>$<nonceHex><ciphertextHex>`. `signing.json` and `karst.jwks` hold this format. */
export function sealPrivateKey(secret: string, plaintext: string): string {
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = xchacha20poly1305Seal(envelopeKey(secret), nonce, plaintext);
  return `$trl$${ENVELOPE_VERSION}$${Buffer.from(nonce).toString("hex")}${Buffer.from(sealed).toString("hex")}`;
}

export function openPrivateKey(secret: string, envelope: string): string {
  const parts = envelope.split("$"); // ["", "trl", version, body]
  if (parts.length !== 4 || parts[1] !== "trl") throw new Error("envelope: malformed");
  if (parts[2] !== ENVELOPE_VERSION) throw new Error(`envelope: unknown version ${parts[2]}`);
  const body = parts[3]!;
  const nonce = Uint8Array.from(Buffer.from(body.slice(0, NONCE_BYTES * 2), "hex"));
  const sealed = Uint8Array.from(Buffer.from(body.slice(NONCE_BYTES * 2), "hex"));
  return new TextDecoder().decode(xchacha20poly1305Open(envelopeKey(secret), nonce, sealed));
}

export async function generateKeyRow(
  alg: KeyAlg,
  secret: string,
  nowMs: number,
  expiresAt: number | null,
): Promise<JwkRow> {
  const curve = alg === "EdDSA" ? "Ed25519" : "P-256";
  const { publicKey, privateKey } = await generateKeyPair(alg, {
    crv: alg === "EdDSA" ? "Ed25519" : undefined,
    extractable: true,
  });
  const pub = await exportJWK(publicKey);
  const priv = await exportJWK(privateKey);
  return {
    id: randomToken(16, "hex"),
    alg,
    publicKey: JSON.stringify({ ...pub, crv: pub.crv ?? curve }),
    privateKey: sealPrivateKey(secret, JSON.stringify(priv)),
    createdAt: nowMs,
    expiresAt,
  };
}

export const importPrivateKey = (row: JwkRow, secret: string): Promise<CryptoKey> =>
  importJWK(JSON.parse(openPrivateKey(secret, row.privateKey)), row.alg) as Promise<CryptoKey>;

export const importPublicKey = (row: JwkRow): Promise<CryptoKey> =>
  importJWK(JSON.parse(row.publicKey), row.alg) as Promise<CryptoKey>;

/** The newest key that has not expired: the one a new grant signs with. */
export function latestKey(rows: readonly JwkRow[], nowMs: number): JwkRow | null {
  return (
    rows
      .filter((row) => row.expiresAt === null || row.expiresAt > nowMs)
      .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
  );
}

export interface SigningKeyStore {
  /** Oldest first. */
  allJwks(): Promise<JwkRow[]>;
  /** An id already present is left as it is. */
  insertJwk(row: JwkRow): Promise<void>;
}

export class MemorySigningKeyStore implements SigningKeyStore {
  readonly #rows = new Map<string, JwkRow>();

  async allJwks(): Promise<JwkRow[]> {
    return [...this.#rows.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  async insertJwk(row: JwkRow): Promise<void> {
    if (!this.#rows.has(row.id)) this.#rows.set(row.id, row);
  }
}

/** The standalone host's key table. Project hosts sign from `.karst/storage/signing.json`. */
export const SIGNING_KEY_DDL = `
create table if not exists karst.jwks (
  id text primary key,
  alg text not null,
  public_key text not null,
  private_key text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz
);
`;

interface SigningKeyRecord {
  readonly id: string;
  readonly alg: string;
  readonly public_key: string;
  readonly private_key: string;
  readonly created_at: Date;
  readonly expires_at: Date | null;
}

interface SigningKeyQuerySource {
  query(text: string, values?: unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}

export class PgSigningKeyStore implements SigningKeyStore {
  readonly #source: SigningKeyQuerySource;

  constructor(source: SigningKeyQuerySource) {
    this.#source = source;
  }

  async allJwks(): Promise<JwkRow[]> {
    const { rows } = await this.#source.query(
      `select id, alg, public_key, private_key, created_at, expires_at
       from karst.jwks order by created_at`,
    );
    return (rows as readonly SigningKeyRecord[]).map((row) => ({
      id: row.id,
      alg: row.alg as KeyAlg,
      publicKey: row.public_key,
      privateKey: row.private_key,
      createdAt: row.created_at.getTime(),
      expiresAt: row.expires_at === null ? null : row.expires_at.getTime(),
    }));
  }

  async insertJwk(row: JwkRow): Promise<void> {
    await this.#source.query(
      `insert into karst.jwks (id, alg, public_key, private_key, created_at, expires_at)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (id) do nothing`,
      [
        row.id,
        row.alg,
        row.publicKey,
        row.privateKey,
        new Date(row.createdAt),
        row.expiresAt === null ? null : new Date(row.expiresAt),
      ],
    );
  }
}
