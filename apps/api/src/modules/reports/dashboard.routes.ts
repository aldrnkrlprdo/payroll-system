import type { FastifyPluginAsync } from "fastify";
import { requirePermission } from "../../core/auth/index.js";
import { container } from "../../container.js";
import { ReportFilterQuery } from "./reports.filters.js";

// The Reports dashboard: payroll, government shares, billing, receivables and headcount for the
// chosen cut-offs (or year), client and detachment.

export const dashboardRoutes: FastifyPluginAsync = async (app) => {
  const dashboard = container.dashboard;
  app.get("/reports/dashboard", { preHandler: requirePermission("reports.read") }, async (req) => dashboard.data(ReportFilterQuery.parse(req.query)));

  app.get("/reports/overview.xlsx", { preHandler: requirePermission("reports.export") }, async (req, reply) => {
    const { filename, data } = await dashboard.overview(ReportFilterQuery.parse(req.query));
    return reply
      .header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("Content-Disposition", `attachment; filename="${filename.replace(/[^\w .-]+/g, "_")}"`)
      .send(data);
  });
};
