import type { FastifyReply, FastifyRequest } from "fastify";
import { AuthenticationError, type AuthenticatedUser, type JwtVerifier } from "./jwt.js";
import { getSessionCookieToken } from "./github-oauth.js";

declare module "fastify" {
  interface FastifyRequest {
    authUser: AuthenticatedUser | null;
  }
}

export function registerAuthContext(app: import("fastify").FastifyInstance): void {
  app.decorateRequest("authUser", null);
}

export function createAuthenticate(verifier: JwtVerifier | undefined) {
  return async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    if (!verifier) {
      await reply.code(503).send({
        error: "authentication_not_configured",
        message: "Configure a trusted identity provider before using protected endpoints"
      });
      return;
    }

    const authorization = request.headers.authorization;
    let token: string | undefined;
    if (authorization) {
      if (!/^Bearer\s+\S+$/i.test(authorization)) {
        await reply.code(401).send({ error: "unauthorized", message: "Bearer access token required" });
        return;
      }
      token = authorization.replace(/^Bearer\s+/i, "");
    } else {
      token = getSessionCookieToken(request.headers.cookie);
    }

    if (!token) {
      await reply.code(401).send({ error: "unauthorized", message: "A valid session or bearer token is required" });
      return;
    }

    try {
      request.authUser = await verifier(token);
    } catch (error) {
      if (error instanceof AuthenticationError) {
        await reply.code(401).send({ error: "invalid_token", message: "Session is invalid or expired" });
        return;
      }
      await reply.code(401).send({ error: "invalid_token", message: "Session is invalid or expired" });
    }
  };
}
