if (process.env.NODE_ENV !== "test") {
  await import("dotenv/config");
}

function readPort(value: string | undefined): number {
  const port = Number(value ?? 3100);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }
  return port;
}

function readPositiveInteger(value: string | undefined, fallback: number, name: string): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function readBoolean(value: string | undefined, fallback = false): boolean {
  if (value === undefined) return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error("DATABASE_SSL must be true or false");
}

function readOptionalUrl(value: string | undefined, name: string): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(value).toString();
  } catch {
    throw new Error(`${name} must be a valid URL`);
  }
}

export interface ProductionConfiguration {
  readonly databaseUrl?: string;
  readonly databaseSsl: boolean;
  readonly authJwksUrl?: string;
  readonly authIssuer?: string;
  readonly authAudience?: string;
}

export function validateProductionConfiguration(config: ProductionConfiguration): void {
  if (!config.databaseUrl) {
    throw new Error("DATABASE_URL is required when NODE_ENV=production");
  }
  if (!config.databaseSsl) {
    throw new Error("DATABASE_SSL=true is required when NODE_ENV=production");
  }
  if (!config.authJwksUrl || !config.authIssuer?.trim() || !config.authAudience?.trim()) {
    throw new Error("AUTH_JWKS_URL, AUTH_ISSUER, and AUTH_AUDIENCE are required when NODE_ENV=production");
  }

  let jwksUrl: URL;
  let issuerUrl: URL;
  try {
    jwksUrl = new URL(config.authJwksUrl);
    issuerUrl = new URL(config.authIssuer);
  } catch {
    throw new Error("AUTH_JWKS_URL and AUTH_ISSUER must be valid HTTPS URLs in production");
  }

  if (
    jwksUrl.protocol !== "https:" ||
    issuerUrl.protocol !== "https:" ||
    jwksUrl.username ||
    jwksUrl.password ||
    issuerUrl.username ||
    issuerUrl.password
  ) {
    throw new Error("AUTH_JWKS_URL and AUTH_ISSUER must use HTTPS without embedded credentials in production");
  }
}

const nodeEnv = process.env.NODE_ENV ?? "development";
if (!["development", "test", "production"].includes(nodeEnv)) {
  throw new Error("NODE_ENV must be development, test, or production");
}

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must use postgres:// or postgresql://");
  }
}

const databaseSsl = readBoolean(process.env.DATABASE_SSL, nodeEnv === "production");
const authJwksUrl = readOptionalUrl(process.env.AUTH_JWKS_URL, "AUTH_JWKS_URL");
const authIssuer = process.env.AUTH_ISSUER;
const authAudience = process.env.AUTH_AUDIENCE;

const githubOAuthClientId = process.env.GITHUB_OAUTH_CLIENT_ID;
const githubOAuthClientSecret = process.env.GITHUB_OAUTH_CLIENT_SECRET;
const githubOAuthRedirectUri = readOptionalUrl(process.env.GITHUB_OAUTH_REDIRECT_URI, "GITHUB_OAUTH_REDIRECT_URI");
const githubOAuthStateSecret = process.env.GITHUB_OAUTH_STATE_SECRET;
const ftreeSessionSecret = process.env.FTREE_SESSION_SECRET;

const githubOAuthValues = [
  githubOAuthClientId,
  githubOAuthClientSecret,
  githubOAuthRedirectUri,
  githubOAuthStateSecret,
  ftreeSessionSecret
];
const githubOAuthConfigured = githubOAuthValues.some(Boolean);
if (githubOAuthConfigured && githubOAuthValues.some((value) => !value)) {
  throw new Error("GitHub OAuth requires GITHUB_OAUTH_CLIENT_ID, GITHUB_OAUTH_CLIENT_SECRET, GITHUB_OAUTH_REDIRECT_URI, GITHUB_OAUTH_STATE_SECRET, and FTREE_SESSION_SECRET together");
}
if (githubOAuthStateSecret && Buffer.byteLength(githubOAuthStateSecret, "utf8") < 32) {
  throw new Error("GITHUB_OAUTH_STATE_SECRET must contain at least 32 bytes");
}
if (ftreeSessionSecret && Buffer.byteLength(ftreeSessionSecret, "utf8") < 32) {
  throw new Error("FTREE_SESSION_SECRET must contain at least 32 bytes");
}
if (nodeEnv === "production" && githubOAuthRedirectUri && new URL(githubOAuthRedirectUri).protocol !== "https:") {
  throw new Error("GITHUB_OAUTH_REDIRECT_URI must use HTTPS in production");
}

if (nodeEnv === "production") {
  validateProductionConfiguration({
    databaseUrl,
    databaseSsl,
    authJwksUrl,
    authIssuer,
    authAudience
  });
}

export const env = {
  nodeEnv,
  host: process.env.HOST ?? "127.0.0.1",
  port: readPort(process.env.PORT),
  logLevel: process.env.LOG_LEVEL ?? "info",
  databaseUrl,
  databaseSsl,
  databaseLoginRole: process.env.DATABASE_LOGIN_ROLE ?? "ftree_app_login",
  databasePoolMax: readPositiveInteger(process.env.DATABASE_POOL_MAX, 5, "DATABASE_POOL_MAX"),
  databaseConnectionTimeoutMs: readPositiveInteger(
    process.env.DATABASE_CONNECTION_TIMEOUT_MS,
    5_000,
    "DATABASE_CONNECTION_TIMEOUT_MS"
  ),
  databaseIdleTimeoutMs: readPositiveInteger(
    process.env.DATABASE_IDLE_TIMEOUT_MS,
    10_000,
    "DATABASE_IDLE_TIMEOUT_MS"
  ),
  authJwksUrl,
  authIssuer,
  authAudience,
  githubOAuthClientId,
  githubOAuthClientSecret,
  githubOAuthRedirectUri,
  githubOAuthStateSecret,
  ftreeSessionSecret
} as const;
