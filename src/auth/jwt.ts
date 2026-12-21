import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyOptions } from "jose";
import { env } from "../config/env.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface AuthenticatedUser {
  readonly id: string;
  readonly issuer: string;
  readonly audience: string | string[];
}

export type JwtVerifier = (token: string) => Promise<AuthenticatedUser>;

export class AuthenticationError extends Error {
  constructor(message = "Invalid or expired access token") {
    super(message);
    this.name = "AuthenticationError";
  }
}

function parseUser(payload: JWTPayload, issuer: string, audience: string | string[]): AuthenticatedUser {
  if (typeof payload.sub !== "string" || !UUID_PATTERN.test(payload.sub)) {
    throw new AuthenticationError("Token subject must be a valid user UUID");
  }
  return { id: payload.sub, issuer, audience };
}

/** Build a verifier for an OIDC-compatible issuer publishing a JWKS endpoint. */
export function createJwtVerifier(options: {
  jwksUrl: string;
  issuer: string;
  audience: string;
  algorithms?: JWTVerifyOptions["algorithms"];
}): JwtVerifier {
  const jwksUrl = new URL(options.jwksUrl);
  if (jwksUrl.protocol !== "https:" && !(env.nodeEnv !== "production" && jwksUrl.hostname === "localhost")) {
    throw new Error("AUTH_JWKS_URL must use HTTPS outside local development");
  }
  const jwks = createRemoteJWKSet(jwksUrl);
  const algorithms = options.algorithms ?? ["RS256", "ES256"];

  return async (token: string) => {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: options.issuer,
        audience: options.audience,
        algorithms
      });
      return parseUser(payload, options.issuer, options.audience);
    } catch {
      throw new AuthenticationError();
    }
  };
}

export function createConfiguredJwtVerifier(): JwtVerifier | undefined {
  const values = [env.authJwksUrl, env.authIssuer, env.authAudience];
  if (values.every((value) => !value)) return undefined;
  if (values.some((value) => !value)) {
    throw new Error("AUTH_JWKS_URL, AUTH_ISSUER, and AUTH_AUDIENCE must be configured together");
  }
  return createJwtVerifier({
    jwksUrl: env.authJwksUrl!,
    issuer: env.authIssuer!,
    audience: env.authAudience!
  });
}

export function isValidUserUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}
