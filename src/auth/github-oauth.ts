import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { FastifyInstance } from "fastify";
import { AuthenticationError, type AuthenticatedUser, type JwtVerifier } from "./jwt.js";

const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_URL = "https://api.github.com/user";
export const GITHUB_IDENTITY_ISSUER = "https://github.com";
export const FTREE_SESSION_ISSUER = "https://ftree.local/auth/github";
export const FTREE_SESSION_AUDIENCE = "ftree-api";
const STATE_COOKIE = "ftree_github_oauth_state";
const SESSION_COOKIE = "ftree_session";
const SESSION_TTL_SECONDS = 15 * 60;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface GitHubOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly stateSecret: string;
  readonly sessionSecret: string;
  readonly secureCookies: boolean;
}

export type GitHubIdentityResolver = (
  provider: "github",
  issuer: string,
  subject: string
) => Promise<string | null>;

export interface GitHubOAuthRouteOptions {
  readonly config: GitHubOAuthConfig | null;
  readonly resolveIdentity: GitHubIdentityResolver;
  readonly fetchImpl?: typeof fetch;
}

function hmac(value: string, secret: string): string {
  return createHmac("sha256", secret).update(value).digest("base64url");
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

function cookie(name: string, value: string, path: string, maxAge: number, secure: boolean): string {
  return [
    `${name}=${value}`,
    `Path=${path}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    ...(secure ? ["Secure"] : [])
  ].join("; ");
}

export function createGitHubSessionVerifier(secret: string): JwtVerifier {
  if (Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("FTREE_SESSION_SECRET must contain at least 32 bytes");
  }
  const key = new TextEncoder().encode(secret);
  return async (token: string): Promise<AuthenticatedUser> => {
    try {
      const { payload } = await jwtVerify(token, key, {
        issuer: FTREE_SESSION_ISSUER,
        audience: FTREE_SESSION_AUDIENCE,
        algorithms: ["HS256"]
      });
      if (typeof payload.sub !== "string" || !UUID_PATTERN.test(payload.sub)) {
        throw new AuthenticationError();
      }
      return {
        id: payload.sub,
        issuer: FTREE_SESSION_ISSUER,
        audience: FTREE_SESSION_AUDIENCE
      };
    } catch {
      throw new AuthenticationError();
    }
  };
}

export function createCombinedJwtVerifier(...verifiers: Array<JwtVerifier | undefined>): JwtVerifier | undefined {
  const active = verifiers.filter((item): item is JwtVerifier => Boolean(item));
  if (active.length === 0) return undefined;
  return async (token: string) => {
    for (const verifier of active) {
      try {
        return await verifier(token);
      } catch {
        // A token must pass one explicitly configured verifier.
      }
    }
    throw new AuthenticationError();
  };
}

export async function registerGitHubOAuthRoutes(
  app: FastifyInstance,
  options: GitHubOAuthRouteOptions
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;

  app.get("/auth/github", async (_request, reply) => {
    const config = options.config;
    if (!config) {
      return reply.code(503).send({ error: "github_oauth_not_configured" });
    }
    const state = randomBytes(32).toString("base64url");
    const signedState = `${state}.${hmac(state, config.stateSecret)}`;
    const authorization = new URL(GITHUB_AUTHORIZE_URL);
    authorization.searchParams.set("client_id", config.clientId);
    authorization.searchParams.set("redirect_uri", config.redirectUri);
    authorization.searchParams.set("state", state);
    authorization.searchParams.set("allow_signup", "false");
    reply.header("set-cookie", cookie(STATE_COOKIE, signedState, "/auth/github/callback", 600, config.secureCookies));
    return reply.redirect(authorization.toString(), 302);
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    "/auth/github/callback",
    async (request, reply) => {
      const config = options.config;
      if (!config) return reply.code(503).send({ error: "github_oauth_not_configured" });

      const clearState = cookie(STATE_COOKIE, "", "/auth/github/callback", 0, config.secureCookies);
      const stateCookie = cookieValue(request.headers.cookie, STATE_COOKIE);
      const suppliedState = request.query.state;
      const code = request.query.code;

      reply.header("set-cookie", clearState);
      if (request.query.error) return reply.code(401).send({ error: "github_authorization_denied" });
      if (!code || !suppliedState || !stateCookie || code.length > 2048) {
        return reply.code(400).send({ error: "github_oauth_callback_invalid" });
      }

      const [storedState, storedMac, extra] = stateCookie.split(".");
      if (extra !== undefined || !storedState || !storedMac ||
          !safeEqual(storedState, suppliedState) ||
          !safeEqual(storedMac, hmac(storedState, config.stateSecret))) {
        return reply.code(400).send({ error: "github_oauth_state_invalid" });
      }

      try {
        const tokenResponse = await fetchImpl(GITHUB_TOKEN_URL, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "user-agent": "FTREE-Sandbox"
          },
          body: JSON.stringify({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            code,
            redirect_uri: config.redirectUri
          }),
          signal: AbortSignal.timeout(10_000)
        });
        if (!tokenResponse.ok) return reply.code(502).send({ error: "github_token_exchange_failed" });
        const tokenBody = await tokenResponse.json() as { access_token?: unknown; error?: unknown };
        if (typeof tokenBody.access_token !== "string" || tokenBody.access_token.length < 1 ||
            tokenBody.access_token.length > 4096) {
          return reply.code(502).send({ error: "github_token_exchange_failed" });
        }

        const userResponse = await fetchImpl(GITHUB_USER_URL, {
          headers: {
            authorization: `Bearer ${tokenBody.access_token}`,
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "user-agent": "FTREE-Sandbox"
          },
          signal: AbortSignal.timeout(10_000)
        });
        if (!userResponse.ok) return reply.code(502).send({ error: "github_identity_verification_failed" });
        const githubUser = await userResponse.json() as { id?: unknown };
        if (typeof githubUser.id !== "number" || !Number.isSafeInteger(githubUser.id) || githubUser.id <= 0) {
          return reply.code(502).send({ error: "github_identity_verification_failed" });
        }

        const userId = await options.resolveIdentity("github", GITHUB_IDENTITY_ISSUER, String(githubUser.id));
        if (!userId || !UUID_PATTERN.test(userId)) {
          return reply.code(403).send({
            error: "github_identity_not_linked",
            message: "This GitHub account has not been linked to an existing FTREE user by an administrator."
          });
        }

        const sessionToken = await new SignJWT({
          provider: "github",
          externalSubject: String(githubUser.id)
        })
          .setProtectedHeader({ alg: "HS256", typ: "JWT" })
          .setIssuer(FTREE_SESSION_ISSUER)
          .setAudience(FTREE_SESSION_AUDIENCE)
          .setSubject(userId)
          .setIssuedAt()
          .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
          .sign(new TextEncoder().encode(config.sessionSecret));

        reply.header("set-cookie", [
          clearState,
          cookie(SESSION_COOKIE, sessionToken, "/", SESSION_TTL_SECONDS, config.secureCookies)
        ]);
        return reply.redirect("/app/", 302);
      } catch {
        return reply.code(502).send({ error: "github_oauth_unavailable" });
      }
    }
  );

  app.post("/auth/logout", async (_request, reply) => {
    const secure = options.config?.secureCookies ?? true;
    reply.header("set-cookie", cookie(SESSION_COOKIE, "", "/", 0, secure));
    return reply.code(204).send();
  });
}

export function getSessionCookieToken(cookieHeader: string | undefined): string | undefined {
  return cookieValue(cookieHeader, SESSION_COOKIE);
}
