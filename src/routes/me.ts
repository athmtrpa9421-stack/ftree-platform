import type { FastifyInstance } from "fastify";
import { createAuthenticate } from "../auth/plugin.js";
import type { JwtVerifier } from "../auth/jwt.js";

export async function registerMeRoutes(
  app: FastifyInstance,
  options: { verifier: JwtVerifier | undefined }
): Promise<void> {
  app.get("/api/v1/me", {
    preHandler: createAuthenticate(options.verifier)
  }, async (request) => ({
    user: {
      id: request.authUser!.id,
      issuer: request.authUser!.issuer,
      audience: request.authUser!.audience
    }
  }));
}
