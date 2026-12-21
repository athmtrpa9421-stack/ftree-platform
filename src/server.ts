import { buildApp } from "./app.js";
import { env } from "./config/env.js";

const app = buildApp();

try {
  await app.listen({ host: env.host, port: env.port });
} catch (error) {
  app.log.error(error, "FTREE backend failed to start");
  await app.close();
  process.exitCode = 1;
}
