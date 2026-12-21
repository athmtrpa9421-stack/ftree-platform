import {
  CloudflareAccessAuthError,
  createCloudflareAccessVerifier,
  type CloudflareAccessVerifier
} from "./access.js";
import {
  resolveFtreeUserId,
  type FtreeIdentityResolver
} from "./identity-mapping.js";
import {
  createHyperdriveTransactionPool,
  type HyperdriveBinding
} from "./hyperdrive.js";
import {
  withUserTransaction,
  type TransactionPool
} from "../db/tenant.js";

export interface CloudflareWorkerEnv {
  readonly ACCESS_TEAM_DOMAIN?: string;
  readonly ACCESS_AUDIENCE?: string;
  readonly DATABASE_LOGIN_ROLE?: string;
  readonly HYPERDRIVE?: HyperdriveBinding;
}

interface WorkerDependencies {
  /** Test seams; production uses the verifier and database bindings. */
  readonly verifyAccessToken?: CloudflareAccessVerifier;
  readonly resolveIdentity?: FtreeIdentityResolver;
  readonly verifyTenantContext?: (pool: TransactionPool | undefined, userId: string, loginRole: string) => Promise<void>;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

export function createCloudflareWorker(dependencies: WorkerDependencies = {}) {
  let cachedConfig = "";
  let cachedVerifier: CloudflareAccessVerifier | undefined;

  function getVerifier(env: CloudflareWorkerEnv): CloudflareAccessVerifier | undefined {
    if (dependencies.verifyAccessToken) return dependencies.verifyAccessToken;
    if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUDIENCE) return undefined;

    const key = env.ACCESS_TEAM_DOMAIN + "\n" + env.ACCESS_AUDIENCE;
    if (key !== cachedConfig || !cachedVerifier) {
      cachedConfig = key;
      cachedVerifier = createCloudflareAccessVerifier({
        teamDomain: env.ACCESS_TEAM_DOMAIN,
        audience: env.ACCESS_AUDIENCE
      });
    }
    return cachedVerifier;
  }

  async function handleAuthenticatedRequest(
    request: Request,
    env: CloudflareWorkerEnv,
    requireTenantContext: boolean
  ): Promise<Response> {
    let verifier: CloudflareAccessVerifier | undefined;
    try {
      verifier = getVerifier(env);
    } catch {
      return json({ error: "access_configuration_invalid" }, 503);
    }
    if (!verifier) return json({ error: "access_not_configured" }, 503);

    const token = request.headers.get("cf-access-jwt-assertion");
    if (!token) return json({ error: "unauthorized" }, 401);

    try {
      const identity = await verifier(token);
      let pool: TransactionPool | undefined;
      if (env.HYPERDRIVE) {
        try {
          pool = createHyperdriveTransactionPool(env.HYPERDRIVE);
        } catch {
          return json({ error: "database_configuration_invalid" }, 503);
        }
      }

      const resolveIdentity: FtreeIdentityResolver | undefined =
        dependencies.resolveIdentity ??
        (pool ? (external) => resolveFtreeUserId(pool!, external) : undefined);
      if (!resolveIdentity) {
        return json({ error: "identity_mapping_not_configured" }, 503);
      }

      let userId: string | null;
      try {
        userId = await resolveIdentity({
          provider: "cloudflare_access",
          issuer: new URL(env.ACCESS_TEAM_DOMAIN!).origin,
          subject: identity.subject
        });
      } catch {
        return json({ error: "identity_mapping_unavailable" }, 503);
      }
      if (!userId) return json({ error: "identity_not_mapped" }, 403);

      if (!requireTenantContext) {
        return json({
          authenticated: true,
          identityProvider: "cloudflare_access",
          databaseIdentityMapping: "verified"
        });
      }

      const loginRole = env.DATABASE_LOGIN_ROLE ?? "ftree_app_login";
      try {
        if (dependencies.verifyTenantContext) {
          await dependencies.verifyTenantContext(pool, userId, loginRole);
        } else {
          if (!pool) return json({ error: "database_not_configured" }, 503);
          await withUserTransaction(
            pool,
            userId,
            async (tx) => {
              if (tx.userId !== userId) {
                throw new Error("Tenant transaction identity mismatch");
              }
            },
            loginRole
          );
        }
      } catch {
        return json({ error: "tenant_database_access_unavailable" }, 503);
      }

      return json({
        authenticated: true,
        identityProvider: "cloudflare_access",
        user: { id: userId },
        tenantContext: "verified"
      });
    } catch (error) {
      if (error instanceof CloudflareAccessAuthError) {
        return json({ error: "invalid_access_token" }, 401);
      }
      return json({ error: "access_verification_failed" }, 401);
    }
  }

  return {
    async fetch(request: Request, env: CloudflareWorkerEnv): Promise<Response> {
      const url = new URL(request.url);

      if (url.pathname === "/health/live") {
        if (request.method !== "GET") {
          return json({ error: "method_not_allowed" }, 405);
        }
        return json({
          status: "ok",
          service: "ftree-cloudflare-adapter",
          check: "liveness"
        });
      }

      if (url.pathname === "/api/admin/session" || url.pathname === "/api/v1/me") {
        if (request.method !== "GET") {
          return json({ error: "method_not_allowed" }, 405);
        }
        return handleAuthenticatedRequest(
          request,
          env,
          url.pathname === "/api/v1/me"
        );
      }

      return json({ error: "not_found" }, 404);
    }
  };
}

const worker = createCloudflareWorker();
export default worker;
