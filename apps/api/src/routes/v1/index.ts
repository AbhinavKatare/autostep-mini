import type { FastifyInstance } from "fastify";
import activitiesRoutes from "./activities.routes.js";
import agentRoutes from "./agent.routes.js";
import analysisRoutes from "./analysis.routes.js";
import automationsRoutes from "./automations.routes.js";
import connectorsRoutes from "./connectors.routes.js";
import devRoutes from "./dev.routes.js";
import healthRoutes from "./health.routes.js";
import opportunitiesRoutes from "./opportunities.routes.js";
import roiRoutes from "./roi.routes.js";
import settingsRoutes from "./settings.routes.js";
import webhooksRoutes from "./webhooks.routes.js";

export default async function v1Routes(app: FastifyInstance): Promise<void> {
  await app.register(healthRoutes);
  await app.register(activitiesRoutes, { prefix: "/activities" });
  await app.register(agentRoutes, { prefix: "/agent" });
  await app.register(analysisRoutes, { prefix: "/analysis" });
  await app.register(automationsRoutes, { prefix: "/automations" });
  await app.register(connectorsRoutes, { prefix: "/connectors" });
  await app.register(opportunitiesRoutes, { prefix: "/opportunities" });
  await app.register(webhooksRoutes, { prefix: "/webhooks" });
  await app.register(roiRoutes, { prefix: "/roi" });
  await app.register(settingsRoutes, { prefix: "/settings" });
  await app.register(devRoutes, { prefix: "/dev" });
}
