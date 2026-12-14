import { timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, errors as joseErrors, type JWTPayload, type JWTVerifyOptions } from "jose";

/**
 * Authentication and authorization for `jaiph serve` (REST + MCP Streamable
 * HTTP). Two production modes plus an open loopback-dev mode:
 *
 * - **none** — no `JAIPH_SERVE_TOKEN` and no OIDC config. Every caller is the
 *   `anonymous` principal with all capabilities. This is the default on
 *   loopback. A non-loopback bind in this mode still requires `--allow-anonymous`.
 * - **static** — `JAIPH_SERVE_TOKEN` is a single shared secret. It is a
 *   **single-operator** gate: the one `operator` principal holds every
 *   capability and can inspect/cancel every run. It is NOT multi-tenant
 *   authentication — there is no per-user identity, revocation, or per-action
 *   authorization. Use OIDC for that.
 * - **oidc** — a standard OIDC/JWT bearer. Tokens are verified against the
 *   issuer's JWKS (a maintained JWT library, `jose`, does the crypto: signature,
 *   `exp`/`nbf`, `aud`, `iss`, and `kid` selection with unknown-key refetch).
 *   The principal identity is the token `sub`, falling back to `client_id` for
 *   `sub`-less machine tokens, each namespaced by its claim type (`sub:` /
 *   `client_id:`) so two different claim types with the same raw value — or a
 *   subject equal to the `operator`/`anonymous` sentinels — can never share a
 *   run-visibility bucket or idempotency namespace; a verified token carrying
 *   neither claim is rejected (never a shared constant — finding M-9). Its
 *   capabilities come from OAuth
 *   scopes (`jaiph:invoke` / `jaiph:inspect` / `jaiph:cancel`); it may
 *   inspect/cancel only the runs it created.
 */

/** A distinct action a principal may be authorized for. */
export type Capability = "invoke" | "inspect" | "cancel";

/** Every capability — held by the single operator and the open-mode principal. */
export const ALL_CAPABILITIES: readonly Capability[] = ["invoke", "inspect", "cancel"];

/** OAuth scope string that grants each capability. */
const SCOPE_FOR: Record<string, Capability> = {
  "jaiph:invoke": "invoke",
  "jaiph:inspect": "inspect",
  "jaiph:cancel": "cancel",
};

/**
 * An authenticated (or anonymous) caller. `subject` is the stable audit
 * identity — never a token — persisted to run metadata and written to audit
 * logs, OTLP resource attributes, and Sentry tags.
 */
export interface Principal {
  /** Audit identity: `sub:<sub>` else `client_id:<client_id>` (oidc), `operator` (static), `anonymous` (open). */
  subject: string;
  /** Actions this principal is authorized for. */
  capabilities: Set<Capability>;
  /**
   * When true the principal may inspect/cancel every run (the single operator
   * and the open-mode caller); when false it is scoped to runs it created.
   */
  ownsAllRuns: boolean;
}

/** A successful authentication. */
export interface AuthOk {
  ok: true;
  principal: Principal;
}

/** A failed authentication — carries the HTTP status/error shape to return. */
export interface AuthFail {
  ok: false;
  status: number;
  code: string;
  message: string;
}

export type AuthResult = AuthOk | AuthFail;

export interface Authenticator {
  /** `false` only in open mode (no token, no OIDC) — used for startup logging. */
  readonly enabled: boolean;
  /** Mode label for the startup banner. */
  readonly mode: "none" | "static" | "oidc";
  /** Lowercased extra token header (`JAIPH_SERVE_TOKEN_HEADER`), static mode only. */
  readonly tokenHeader?: string;
  /**
   * Verify a request's `Authorization` header (or, in static mode with a
   * configured `tokenHeader`, that header's raw value) into a principal or a failure.
   */
  authenticate(authorizationHeader: string | undefined, tokenHeaderValue?: string): Promise<AuthResult>;
}

/** OIDC/JWT mode configuration, resolved from env at startup. */
export interface OidcConfig {
  /** Expected `iss` claim and (unless `jwksUri` is set) the discovery base. */
  issuer: string;
  /** Expected `aud` claim. */
  audience: string;
  /** JWKS URI; when absent it is discovered from the issuer's well-known doc. */
  jwksUri?: string;
}

export interface AuthConfig {
  /** Static single-operator shared secret (`JAIPH_SERVE_TOKEN`). */
  token?: string;
  /** OIDC/JWT mode; takes precedence over `token` when both are set. */
  oidc?: OidcConfig;
  /**
   * Extra header carrying the static token as its whole value
   * (`JAIPH_SERVE_TOKEN_HEADER` / `--token-header`), for proxies that strip
   * `Authorization`. Static mode only.
   */
  tokenHeader?: string;
}

/** The open-mode principal: anonymous, all capabilities, sees every run. */
export function openPrincipal(): Principal {
  return { subject: "anonymous", capabilities: new Set(ALL_CAPABILITIES), ownsAllRuns: true };
}

/**
 * Extract the token from an `Authorization: Bearer <token>` header. The scheme
 * match is case-insensitive: RFC 7235 auth schemes are case-insensitive, so
 * `bearer <token>` / `BEARER <token>` are accepted alongside `Bearer <token>`.
 */
function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : null;
}

/**
 * Map a verified JWT's scope claims to capabilities. Reads the standard OAuth
 * `scope` (space-delimited string) and the `scp` (array) claim; unknown scopes
 * are ignored. A token with none of the `jaiph:*` scopes gets no capability, so
 * every action is refused (403) — the insufficient-scope contract.
 */
/**
 * Derive the stable audit/isolation identity from a verified token. Prefer the
 * standard `sub`; fall back to `client_id` (OAuth2 client-credentials / machine
 * tokens commonly omit `sub`). The identity is namespaced by its claim type —
 * `sub:<sub>` or `client_id:<client_id>` — so a `sub` and a `client_id` that
 * carry the same raw value are distinct principals, and no verified subject can
 * ever equal the `operator` (static) or `anonymous` (open) sentinels that scope
 * run visibility and idempotency in `handler.ts`. Returns `null` when neither
 * claim is a non-empty string — such a token is rejected rather than collapsed
 * onto a shared constant, so two distinct callers can never share a
 * run-visibility bucket or idempotency namespace (finding M-9).
 */
export function principalSubject(payload: JWTPayload): string | null {
  if (typeof payload.sub === "string" && payload.sub.length > 0) return `sub:${payload.sub}`;
  const clientId = (payload as Record<string, unknown>).client_id;
  if (typeof clientId === "string" && clientId.length > 0) return `client_id:${clientId}`;
  return null;
}

export function capabilitiesFromClaims(payload: JWTPayload): Set<Capability> {
  const caps = new Set<Capability>();
  const raw: string[] = [];
  if (typeof payload.scope === "string") raw.push(...payload.scope.split(/\s+/));
  const scp = (payload as Record<string, unknown>).scp;
  if (Array.isArray(scp)) for (const s of scp) if (typeof s === "string") raw.push(s);
  for (const s of raw) {
    const cap = SCOPE_FOR[s];
    if (cap) caps.add(cap);
  }
  return caps;
}

function unauthorized(message: string): AuthFail {
  return { ok: false, status: 401, code: "E_UNAUTHORIZED", message };
}

/** Constant-time compare; length mismatch is short-circuited (timingSafeEqual throws on it). */
function tokenMatches(provided: string, expected: Buffer): boolean {
  const providedBuf = Buffer.from(provided);
  return providedBuf.length === expected.length && timingSafeEqual(providedBuf, expected);
}

/** Static single-operator authenticator: one shared secret, all capabilities. */
function createStaticAuthenticator(token: string, tokenHeader: string | undefined): Authenticator {
  const expected = Buffer.from(token);
  return {
    enabled: true,
    mode: "static",
    tokenHeader,
    authenticate(header, tokenHeaderValue): Promise<AuthResult> {
      const provided = bearerToken(header);
      const custom = tokenHeader !== undefined && tokenHeaderValue ? tokenHeaderValue : null;
      if (provided === null && custom === null) return Promise.resolve(unauthorized("missing bearer token"));
      // Either credential may carry the token; both are compared in constant time.
      const bearerOk = provided !== null && tokenMatches(provided, expected);
      const customOk = custom !== null && tokenMatches(custom, expected);
      if (!bearerOk && !customOk) return Promise.resolve(unauthorized("invalid bearer token"));
      return Promise.resolve({
        ok: true,
        principal: { subject: "operator", capabilities: new Set(ALL_CAPABILITIES), ownsAllRuns: true },
      });
    },
  };
}

/** How long OIDC discovery may take before it is treated as a server failure. */
export const OIDC_DISCOVERY_TIMEOUT_MS = 10_000;

/**
 * Whether a discovered `jwks_uri` is trusted for the configured issuer. A JWKS
 * fetched over plain HTTP can be swapped by a network attacker, so `https:` is
 * required — except when the issuer itself is loopback HTTP
 * (`http://localhost` / `http://127.0.0.1`), which has no network hop to attack
 * and is the only way local IdP fixtures (tests) can run without TLS.
 */
export function jwksUriAllowed(jwksUri: string, issuer: string): boolean {
  if (/^https:\/\//i.test(jwksUri)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(issuer);
}

/**
 * Discover the JWKS URI from the issuer's OpenID configuration document. The
 * fetch is bounded by `OIDC_DISCOVERY_TIMEOUT_MS` so a stalled IdP fails
 * startup rather than hanging. The document's `issuer` must equal the configured
 * issuer (an OIDC requirement — a mismatch means the discovery endpoint is
 * misconfigured or spoofed), and the `jwks_uri` must be `https:` unless the
 * issuer is loopback HTTP (see `jwksUriAllowed`).
 */
export async function discoverJwksUri(issuer: string, timeoutMs = OIDC_DISCOVERY_TIMEOUT_MS): Promise<string> {
  const url = `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`OIDC discovery failed: ${url} returned ${res.status}`);
  const doc = (await res.json()) as { issuer?: unknown; jwks_uri?: unknown };
  if (doc.issuer !== issuer) {
    throw new Error(
      `OIDC discovery document at ${url} has issuer "${String(doc.issuer)}", expected "${issuer}"`,
    );
  }
  if (typeof doc.jwks_uri !== "string" || doc.jwks_uri.length === 0) {
    throw new Error(`OIDC discovery document at ${url} has no jwks_uri`);
  }
  if (!jwksUriAllowed(doc.jwks_uri, issuer)) {
    throw new Error(`OIDC discovery document at ${url} has a non-https jwks_uri "${doc.jwks_uri}"`);
  }
  return doc.jwks_uri;
}

/**
 * Map a `jose` verification error to the HTTP failure shape. Expired,
 * wrong-audience/issuer, unknown-key, and bad-signature tokens are all client
 * errors (401 with a distinguishing code/message); a JWKS fetch/timeout is a
 * server-side dependency failure (503) so a client is not told its valid token
 * is invalid when the IdP is unreachable.
 */
function mapVerifyError(err: unknown): AuthFail {
  if (err instanceof joseErrors.JWTExpired) {
    return { ok: false, status: 401, code: "E_TOKEN_EXPIRED", message: "token has expired" };
  }
  if (err instanceof joseErrors.JWTClaimValidationFailed) {
    return { ok: false, status: 401, code: "E_TOKEN_INVALID", message: `token claim "${err.claim}" is invalid` };
  }
  if (err instanceof joseErrors.JWKSNoMatchingKey) {
    return { ok: false, status: 401, code: "E_TOKEN_INVALID", message: "token signed by an unknown key" };
  }
  if (err instanceof joseErrors.JWKSTimeout) {
    return { ok: false, status: 503, code: "E_AUTH_UNAVAILABLE", message: "identity provider key set is unavailable" };
  }
  if (err instanceof joseErrors.JOSEError) {
    return { ok: false, status: 401, code: "E_TOKEN_INVALID", message: "token verification failed" };
  }
  // A non-jose error means the JWKS could not be fetched/discovered.
  return { ok: false, status: 503, code: "E_AUTH_UNAVAILABLE", message: "identity provider is unavailable" };
}

/**
 * Asymmetric JWS algorithms accepted for OIDC token verification, pinned as an
 * explicit allowlist (finding L-3, defense-in-depth). Covers the RSA (`RS*` /
 * `PS*`), ECDSA (`ES256`/`ES384`/`ES512`), and EdDSA families every standard
 * OIDC IdP signs with, and deliberately excludes symmetric algorithms (`HS*`),
 * `alg: none`, and the non-recommended secp256k1 curve (`ES256K`). Pinning it
 * means a future JWKS or key-type change can never make an RS↔HS confusion or
 * an `alg: none` forgery reachable, even though `jose` also rejects those today.
 */
export const OIDC_JWT_ALGORITHMS: readonly string[] = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
];

/**
 * Verification options for an OIDC token: the expected `iss`/`aud` claims, the
 * pinned `algorithms` allowlist, and a required `exp` claim so a signed token
 * with no expiry is rejected rather than accepted forever (`jose` only validates
 * `exp` when it is present). A fresh algorithms array is returned so the exported
 * constant can never be mutated by `jose`.
 */
export function oidcVerifyOptions(cfg: OidcConfig): JWTVerifyOptions {
  return {
    issuer: cfg.issuer,
    audience: cfg.audience,
    algorithms: [...OIDC_JWT_ALGORITHMS],
    requiredClaims: ["exp"],
  };
}

/** OIDC/JWT authenticator. JWKS is resolved lazily and cached (with refetch on unknown kid). */
function createOidcAuthenticator(cfg: OidcConfig): Authenticator {
  type Jwks = ReturnType<typeof createRemoteJWKSet>;
  let jwks: Jwks | undefined;
  let pending: Promise<Jwks> | undefined;

  async function resolveJwks(): Promise<Jwks> {
    if (jwks) return jwks;
    if (!pending) {
      pending = (async (): Promise<Jwks> => {
        const uri = cfg.jwksUri ?? (await discoverJwksUri(cfg.issuer));
        const set = createRemoteJWKSet(new URL(uri));
        jwks = set;
        return set;
      })().catch((err) => {
        // Let the next request retry discovery rather than caching the failure.
        pending = undefined;
        throw err;
      });
    }
    return pending;
  }

  return {
    enabled: true,
    mode: "oidc",
    async authenticate(header): Promise<AuthResult> {
      const token = bearerToken(header);
      if (token === null) return unauthorized("missing bearer token");
      let keys: Jwks;
      try {
        keys = await resolveJwks();
      } catch (err) {
        return mapVerifyError(err);
      }
      try {
        const { payload } = await jwtVerify(token, keys, oidcVerifyOptions(cfg));
        const subject = principalSubject(payload);
        if (subject === null) return unauthorized("token has no subject (sub/client_id) to identify the caller");
        return {
          ok: true,
          principal: { subject, capabilities: capabilitiesFromClaims(payload), ownsAllRuns: false },
        };
      } catch (err) {
        return mapVerifyError(err);
      }
    },
  };
}

/** RFC 9110 `token` grammar for a header field name. */
const HTTP_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const FORBIDDEN_TOKEN_HEADERS = new Set(["authorization", "cookie", "host"]);

/** Fail startup on a token header that is misnamed or set outside static mode. */
function assertTokenHeader(config: AuthConfig): void {
  const name = config.tokenHeader ?? "";
  if (!HTTP_TOKEN.test(name) || FORBIDDEN_TOKEN_HEADERS.has(name.toLowerCase())) {
    throw new Error(
      `JAIPH_SERVE_TOKEN_HEADER "${name}" must be a valid HTTP header name other than Authorization, Cookie, or Host`,
    );
  }
  if (config.oidc) {
    throw new Error("JAIPH_SERVE_TOKEN_HEADER applies only to the static JAIPH_SERVE_TOKEN mode, not to OIDC");
  }
  if (!config.token) {
    throw new Error("JAIPH_SERVE_TOKEN_HEADER requires JAIPH_SERVE_TOKEN to be set");
  }
}

/**
 * Build the authenticator for the resolved config. OIDC wins over a static
 * token when both are present; with neither, open mode (anonymous, all
 * capabilities) is returned.
 */
export function createAuthenticator(config: AuthConfig): Authenticator {
  // An empty-string token (e.g. an unset `${VAR}` expanded by a compose file)
  // is a misconfiguration, never "run open": fail closed with a clear message
  // instead of silently selecting open mode. Checked before OIDC so an empty
  // token is surfaced even alongside OIDC.
  if (config.token !== undefined && config.token.length === 0) {
    throw new Error(
      "JAIPH_SERVE_TOKEN is set but empty — set a non-empty secret, or unset it to run open on loopback",
    );
  }
  if (config.tokenHeader !== undefined) assertTokenHeader(config);
  if (config.oidc) return createOidcAuthenticator(config.oidc);
  if (config.token) return createStaticAuthenticator(config.token, config.tokenHeader?.toLowerCase());
  const principal = openPrincipal();
  return {
    enabled: false,
    mode: "none",
    authenticate: () => Promise.resolve({ ok: true, principal }),
  };
}
