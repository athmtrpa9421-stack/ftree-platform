import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTVerifyGetKey
} from "jose";

export interface CloudflareAccessIdentity {
  /** Cloudflare Access subject. It is not an FTREE database user_id. */
  readonly subject: string;
  readonly email?: string;
  /** Cloudflare's own user UUID; it is not automatically an FTREE user_id. */
  readonly cloudflareUserUuid?: string;
}

export class CloudflareAccessAuthError extends Error {
  constructor(message = "Cloudflare Access token is invalid or expired") {
    super(message);
    this.name = "CloudflareAccessAuthError";
  }
}

export type CloudflareAccessVerifier = (token: string) => Promise<CloudflareAccessIdentity>;

function normalizeTeamDomain(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("ACCESS_TEAM_DOMAIN must be a valid HTTPS URL");
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("ACCESS_TEAM_DOMAIN must be an HTTPS origin without a path, query, or credentials");
  }

  return parsed.origin;
}

/**
 * Verify a Cloudflare Access application JWT. The caller must still map this
 * external identity to an FTREE internal user before tenant database access.
 */
export function createCloudflareAccessVerifier(options: {
  teamDomain: string;
  audience: string;
  jwks?: JWTVerifyGetKey;
}): CloudflareAccessVerifier {
  const issuer = normalizeTeamDomain(options.teamDomain);
  if (!options.audience.trim()) {
    throw new Error("ACCESS_AUDIENCE is required");
  }

  const jwks = options.jwks ?? createRemoteJWKSet(
    new URL("/cdn-cgi/access/certs", issuer)
  );

  return async (token: string) => {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer,
        audience: options.audience,
        algorithms: ["RS256"]
      });

      if (
        payload.type !== "app" ||
        typeof payload.sub !== "string" ||
        payload.sub.trim().length === 0 ||
        payload.service_token_status === true
      ) {
        throw new CloudflareAccessAuthError();
      }

      const email = typeof payload.email === "string" ? payload.email : undefined;
      const cloudflareUserUuid =
        typeof payload.user_uuid === "string" ? payload.user_uuid : undefined;

      return {
        subject: payload.sub,
        ...(email ? { email } : {}),
        ...(cloudflareUserUuid ? { cloudflareUserUuid } : {})
      };
    } catch {
      throw new CloudflareAccessAuthError();
    }
  };
}
