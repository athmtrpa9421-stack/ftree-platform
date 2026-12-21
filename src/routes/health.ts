import type { FastifyInstance } from "fastify";

type HealthRouteOptions = { checkDatabase?: () => Promise<unknown> };
import { getPool, isDatabaseConfigured } from "../db/pool.js";

export async function registerHealthRoutes(
  app: FastifyInstance,
  options: HealthRouteOptions = {}
): Promise<void> {
  app.get("/health/live", async () => ({
    status: "ok",
    service: "ftree-backend",
    check: "liveness"
  }));

  app.get("/health/ready", async (_request, reply) => {
    if (!options.checkDatabase && !isDatabaseConfigured()) {
      return reply.code(503).send({
        status: "not_ready",
        service: "ftree-backend",
        check: "readiness",
        dependencies: { database: "not-configured" }
      });
    }

    try {
      if (options.checkDatabase) {
        await options.checkDatabase();
      } else {
        await getPool().query("SELECT 1");
      }
      return reply.code(200).send({
        status: "ok",
        service: "ftree-backend",
        check: "readiness",
        dependencies: { database: "connected" }
      });
    } catch {
      return reply.code(503).send({
        status: "not_ready",
        service: "ftree-backend",
        check: "readiness",
        dependencies: { database: "unavailable" }
      });
    }
  });
}
