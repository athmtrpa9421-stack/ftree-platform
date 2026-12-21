import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey
} from "jose";

export const GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";
const DEFAULT_JWKS_URL = new URL("https://token.actions.githubusercontent.com/.well-known/jwks");

export interface GitHubActionsTrustPolicy {
  readonly audience: string;
  readonly repositoryId: string;
  readonly repositoryOwnerId: string;
  readonly workflowRef: string;
  readonly ref: string;
  readonly allowedEventNames?: readonly string[];
}

export interface VerifiedGitHubActionsIdentity {
  readonly issuer: typeof GITHUB_ACTIONS_ISSUER;
  readonly subject: string;
  readonly audience: string | string[];
  readonly repositoryId: string;
  readonly repositoryOwnerId: string;
  readonly workflowRef: string;
  readonly ref: string;
  readonly eventName: string;
  readonly runId: string;
}

function claimString(payload: JWTPayload, key: string): string | undefined {
  const value = payload[key];
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return undefined;
}

export function validateGitHubActionsClaims(
  payload: JWTPayload,
  policy: GitHubActionsTrustPolicy
): VerifiedGitHubActionsIdentity {
  const repositoryId = claimString(payload, "repository_id");
  const repositoryOwnerId = claimString(payload, "repository_owner_id");
  const workflowRef = claimString(payload, "workflow_ref");
  const ref = claimString(payload, "ref");
  const eventName = claimString(payload, "event_name");
  const runId = claimString(payload, "run_id");

  if (payload.iss !== GITHUB_ACTIONS_ISSUER) throw new Error("Untrusted GitHub Actions issuer");
  if (!repositoryId || repositoryId !== policy.repositoryId) throw new Error("GitHub repository ID is not trusted");
  if (!repositoryOwnerId || repositoryOwnerId !== policy.repositoryOwnerId) throw new Error("GitHub owner ID is not trusted");
  if (!workflowRef || workflowRef !== policy.workflowRef) throw new Error("GitHub workflow reference is not trusted");
  if (!ref || ref !== policy.ref) throw new Error("Git reference is not trusted");
  if (!eventName || (policy.allowedEventNames && !policy.allowedEventNames.includes(eventName))) {
    throw new Error("GitHub workflow event is not trusted");
  }
  if (!runId || !/^[0-9]+$/.test(runId)) throw new Error("GitHub workflow run ID is invalid");
  if (typeof payload.sub !== "string" || payload.sub.length < 1 || payload.sub.length > 512) {
    throw new Error("GitHub Actions subject claim is invalid");
  }

  return {
    issuer: GITHUB_ACTIONS_ISSUER,
    subject: payload.sub,
    audience: payload.aud as string | string[],
    repositoryId,
    repositoryOwnerId,
    workflowRef,
    ref,
    eventName,
    runId
  };
}

/**
 * Verify a GitHub Actions workload token. This is intentionally separate from
 * end-user authentication: a workflow identity never becomes an FTREE user.
 */
export function createGitHubActionsTokenVerifier(
  policy: GitHubActionsTrustPolicy,
  keySet: JWTVerifyGetKey = createRemoteJWKSet(DEFAULT_JWKS_URL)
) {
  if (!policy.audience || !policy.repositoryId || !policy.repositoryOwnerId ||
      !policy.workflowRef || !policy.ref) {
    throw new Error("GitHub Actions trust policy must be fully specified");
  }

  return async (token: string): Promise<VerifiedGitHubActionsIdentity> => {
    try {
      const { payload } = await jwtVerify(token, keySet, {
        issuer: GITHUB_ACTIONS_ISSUER,
        audience: policy.audience,
        algorithms: ["RS256"]
      });
      return validateGitHubActionsClaims(payload, policy);
    } catch {
      throw new Error("GitHub Actions workload token is invalid or outside the trust policy");
    }
  };
}
