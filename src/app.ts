import Fastify, { type FastifyServerOptions } from "fastify";
import { env } from "./config/env.js";
import { registerHealthRoutes } from "./routes/health.js";
import { createConfiguredJwtVerifier, type JwtVerifier } from "./auth/jwt.js";
import { registerAuthContext } from "./auth/plugin.js";
import { registerMeRoutes } from "./routes/me.js";
import { registerResourceRoutes, type UserTransactionRunner } from "./routes/resources.js";
import { registerDomainRoutes } from "./routes/domains.js";
import { registerTechnologyRoutes } from "./routes/technologies.js";
import { registerResearchSourceRoutes } from "./routes/research-sources.js";
import { registerCoreEntityRoutes } from "./routes/core-entities.js";
import { registerEvidenceRecordRoutes } from "./routes/evidence-records.js";
import { registerExperimentRunRoutes } from "./routes/experiment-runs.js";
import { registerUncertaintyObservationRoutes } from "./routes/uncertainty-observations.js";
import { registerUncertaintyObservationEvidenceRoutes } from "./routes/uncertainty-observation-evidence.js";
import { registerSourceReliabilityAssessmentRoutes } from "./routes/source-reliability-assessments.js";
import { registerSourceIndependenceAssertionRoutes } from "./routes/source-independence-assertions.js";
import { registerResearchSourceVersionRoutes } from "./routes/research-source-versions.js";
import { registerClaimContradictionRoutes } from "./routes/claim-contradictions.js";
import { registerContradictionEvidenceRoutes } from "./routes/contradiction-evidence.js";
import { registerClaimAssessmentRoutes } from "./routes/claim-assessments.js";
import { registerEvidenceProvenanceSnapshotRoutes } from "./routes/evidence-provenance-snapshots.js";
import { registerClaimGovernanceRoutes } from "./routes/claim-governance.js";
import { registerDecisionLinkRoutes } from "./routes/decision-links.js";
import { registerDecisionEventRoutes } from "./routes/decision-events.js";
import { registerGraphEdgeRoutes } from "./routes/graph-edges.js";
import { registerMobileAppRoutes } from "./routes/mobile-app.js";
import {
  createCombinedJwtVerifier,
  createGitHubSessionVerifier,
  registerGitHubOAuthRoutes,
  type GitHubIdentityResolver,
  type GitHubOAuthConfig
} from "./auth/github-oauth.js";
import { resolveFtreeUserId } from "./cloudflare/identity-mapping.js";
import { getPool } from "./db/pool.js";

type AppOptions = FastifyServerOptions & {
  authVerifier?: JwtVerifier | undefined;
  resourceTransaction?: UserTransactionRunner;
  githubOAuth?: GitHubOAuthConfig | null;
  githubIdentityResolver?: GitHubIdentityResolver;
  githubOAuthFetch?: typeof fetch;
  healthDatabaseCheck?: () => Promise<unknown>;
};

export function buildApp(options: AppOptions = {}) {
  const {
    authVerifier,
    resourceTransaction,
    githubOAuth,
    githubIdentityResolver,
    githubOAuthFetch,
    healthDatabaseCheck,
    ...serverOptions
  } = options;

  const oidcVerifier = Object.prototype.hasOwnProperty.call(options, "authVerifier")
    ? authVerifier
    : createConfiguredJwtVerifier();

  const oauthConfig = Object.prototype.hasOwnProperty.call(options, "githubOAuth")
    ? (githubOAuth ?? null)
    : (env.githubOAuthClientId && env.githubOAuthClientSecret &&
       env.githubOAuthRedirectUri && env.githubOAuthStateSecret && env.ftreeSessionSecret
      ? {
          clientId: env.githubOAuthClientId,
          clientSecret: env.githubOAuthClientSecret,
          redirectUri: env.githubOAuthRedirectUri,
          stateSecret: env.githubOAuthStateSecret,
          sessionSecret: env.ftreeSessionSecret,
          secureCookies: env.nodeEnv === "production"
        }
      : null);

  const sessionSecret = oauthConfig?.sessionSecret ?? env.ftreeSessionSecret;
  const sessionVerifier = sessionSecret ? createGitHubSessionVerifier(sessionSecret) : undefined;
  const verifier = createCombinedJwtVerifier(oidcVerifier, sessionVerifier);
  const resolveIdentity: GitHubIdentityResolver = githubIdentityResolver ??
    ((provider, issuer, subject) => resolveFtreeUserId(getPool(), { provider, issuer, subject }));

  const app = Fastify({
    logger: serverOptions.logger ?? (env.nodeEnv === "test"
      ? false
      : { level: env.logLevel }),
    bodyLimit: 1_048_576,
    requestTimeout: 15_000,
    trustProxy: false,
    ...serverOptions
  });

  registerAuthContext(app);
  app.register(registerHealthRoutes, { checkDatabase: healthDatabaseCheck });
  app.register(registerMobileAppRoutes);
  app.register(registerGitHubOAuthRoutes, {
    config: oauthConfig,
    resolveIdentity,
    ...(githubOAuthFetch ? { fetchImpl: githubOAuthFetch } : {})
  });
  app.register(registerMeRoutes, { verifier });
  app.register(registerResourceRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerDomainRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerTechnologyRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerResearchSourceRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerCoreEntityRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerEvidenceRecordRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerExperimentRunRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerUncertaintyObservationRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerUncertaintyObservationEvidenceRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerSourceReliabilityAssessmentRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerSourceIndependenceAssertionRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerResearchSourceVersionRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerClaimContradictionRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerContradictionEvidenceRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerClaimAssessmentRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerEvidenceProvenanceSnapshotRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerDecisionLinkRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerClaimGovernanceRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerDecisionEventRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });
  app.register(registerGraphEdgeRoutes, {
    verifier,
    ...(resourceTransaction ? { withTransaction: resourceTransaction } : {})
  });

  return app;
}
