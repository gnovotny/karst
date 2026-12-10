// A small OIDC provider on `node:http`: discovery, authorize, token, userinfo and JWKS. It refuses
// what a provider refuses (a wrong client, secret, `redirect_uri` or PKCE verifier, an unknown
// bearer token), so a client that gets these wrong fails here too.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";

export interface IdentityProfile {
  readonly sub: string;
  readonly email: string;
  /** Not always a boolean: some providers send `"false"`. */
  readonly emailVerified: boolean | string;
  readonly name?: string;
}

interface AuthorizeRecord {
  readonly redirectUri: string;
  readonly state: string | null;
  readonly codeChallenge: string | null;
  readonly codeChallengeMethod: string | null;
  readonly nonce: string | null;
}

export interface OidcStub {
  readonly issuer: string;
  readonly discoveryUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** The account the next `authorize` signs in. */
  profile: IdentityProfile;
  /** The `iss` of the next authorization response. Defaults to the issuer. */
  callbackIss: string | undefined;
  /** Leaves the email out of ID tokens, so the client has to ask `/userinfo`. */
  idTokenOmitsEmail: boolean;
  /** The `iss` claim of the next ID tokens. Defaults to the issuer. */
  idTokenIssuer: string | undefined;
  /** Bearer tokens `/userinfo` answered. */
  readonly userinfoCalls: string[];
  readonly authorizations: AuthorizeRecord[];
  /** The `error` of each refused `token` exchange. */
  readonly refusedExchanges: string[];
  /** How many `token` exchanges succeeded. */
  exchanges: number;
  /** Every token value this provider issued, to look for at rest. */
  readonly issuedTokens: string[];
  /** An ID token for `profile`, as a browser-side provider SDK would hold one. */
  signIdToken(profile: IdentityProfile, nonce?: string): string;
  close(): Promise<void>;
}

const base64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

export async function startOidcStub(): Promise<OidcStub> {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "stub-key";
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
  const codes = new Map<string, { profile: IdentityProfile; authorize: AuthorizeRecord }>();
  const accessTokens = new Map<string, IdentityProfile>();
  const clientId = "karst-client";
  const clientSecret = `secret-${randomBytes(12).toString("hex")}`;

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", stub.issuer);
    if (url.pathname === "/.well-known/openid-configuration") {
      json(response, 200, {
        issuer: stub.issuer,
        authorization_endpoint: `${stub.issuer}/authorize`,
        token_endpoint: `${stub.issuer}/token`,
        userinfo_endpoint: `${stub.issuer}/userinfo`,
        jwks_uri: `${stub.issuer}/jwks`,
        id_token_signing_alg_values_supported: ["RS256"],
        authorization_response_iss_parameter_supported: true,
      });
      return;
    }
    if (url.pathname === "/jwks") {
      json(response, 200, { keys: [jwk] });
      return;
    }
    if (url.pathname === "/authorize") {
      const authorize: AuthorizeRecord = {
        redirectUri: url.searchParams.get("redirect_uri") ?? "",
        state: url.searchParams.get("state"),
        codeChallenge: url.searchParams.get("code_challenge"),
        codeChallengeMethod: url.searchParams.get("code_challenge_method"),
        nonce: url.searchParams.get("nonce"),
      };
      stub.authorizations.push(authorize);
      if (url.searchParams.get("client_id") !== clientId) {
        json(response, 400, { error: "invalid_client" });
        return;
      }
      const code = randomBytes(16).toString("hex");
      codes.set(code, { profile: stub.profile, authorize });
      const target = new URL(authorize.redirectUri);
      target.searchParams.set("code", code);
      if (authorize.state !== null) target.searchParams.set("state", authorize.state);
      target.searchParams.set("iss", stub.callbackIss ?? stub.issuer);
      response.writeHead(302, { location: target.toString() });
      response.end();
      return;
    }
    if (url.pathname === "/token") {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      request.on("end", () => {
        const form = new URLSearchParams(body);
        const refuse = (status: number, error: string) => {
          stub.refusedExchanges.push(error);
          json(response, status, { error });
        };
        const authorization = request.headers.authorization ?? "";
        const basic = Buffer.from(authorization.replace(/^Basic /u, ""), "base64").toString("utf8");
        if (
          form.get("client_secret") !== clientSecret &&
          basic !== `${clientId}:${clientSecret}` &&
          decodeURIComponent(basic) !== `${clientId}:${clientSecret}`
        ) {
          refuse(401, "invalid_client");
          return;
        }
        const grant = codes.get(form.get("code") ?? "");
        if (grant === undefined) {
          refuse(400, "invalid_grant");
          return;
        }
        codes.delete(form.get("code") ?? "");
        const { profile, authorize } = grant;
        const verifier = form.get("code_verifier") ?? "";
        if (base64url(createHash("sha256").update(verifier).digest()) !== authorize.codeChallenge) {
          refuse(400, "invalid_grant");
          return;
        }
        if (form.get("redirect_uri") !== authorize.redirectUri) {
          refuse(400, "invalid_grant");
          return;
        }
        stub.exchanges += 1;
        const idToken = stub.signIdToken(profile, authorize.nonce ?? undefined);
        const accessToken = `access-${randomBytes(16).toString("hex")}`;
        const refreshToken = `refresh-${randomBytes(16).toString("hex")}`;
        accessTokens.set(accessToken, profile);
        stub.issuedTokens.push(idToken, accessToken, refreshToken);
        json(response, 200, {
          access_token: accessToken,
          refresh_token: refreshToken,
          id_token: idToken,
          token_type: "Bearer",
          expires_in: 3600,
        });
      });
      return;
    }
    if (url.pathname === "/userinfo") {
      const token = (request.headers.authorization ?? "").replace(/^Bearer /u, "");
      const profile = accessTokens.get(token);
      if (profile === undefined) {
        json(response, 401, { error: "invalid_token" });
        return;
      }
      stub.userinfoCalls.push(token);
      json(response, 200, {
        sub: profile.sub,
        email: profile.email,
        email_verified: profile.emailVerified,
      });
      return;
    }
    json(response, 404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const issuer = `http://127.0.0.1:${address.port}`;
  const stub: OidcStub = {
    issuer,
    discoveryUrl: `${issuer}/.well-known/openid-configuration`,
    clientId,
    clientSecret,
    profile: { sub: "subject-1", email: "someone@example.test", emailVerified: true },
    callbackIss: undefined,
    idTokenOmitsEmail: false,
    idTokenIssuer: undefined,
    userinfoCalls: [],
    authorizations: [],
    refusedExchanges: [],
    exchanges: 0,
    issuedTokens: [],
    signIdToken(profile, nonce) {
      const now = Math.floor(Date.now() / 1000);
      const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
      const claims = base64url(
        JSON.stringify({
          iss: stub.idTokenIssuer ?? issuer,
          aud: clientId,
          sub: profile.sub,
          iat: now,
          exp: now + 300,
          ...(nonce === undefined ? {} : { nonce }),
          ...(stub.idTokenOmitsEmail
            ? {}
            : { email: profile.email, email_verified: profile.emailVerified }),
          name: profile.name ?? profile.email,
        }),
      );
      const signature = sign("sha256", Buffer.from(`${header}.${claims}`), privateKey);
      return `${header}.${claims}.${base64url(signature)}`;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  return stub;
}
