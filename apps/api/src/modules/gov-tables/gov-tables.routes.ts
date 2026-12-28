import { HolidayInput, MinimumWageInput, MinimumWageUpdateInput, PagibigRateInput, PhilhealthRateInput, SettingsInput } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../core/auth/index.js';
import { idParam } from '../../core/http/index.js';
import { container } from '../../container.js';

const YearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) });

export const govTableRoutes: FastifyPluginAsync = async (app) => {
  const { govTables } = container;
  const canManage = { preHandler: requirePermission('govTables.manage') };
  const signedIn = { preHandler: requireAuth };

  app.get('/rates', signedIn, async () => govTables.overview());

  app.post('/rates/philhealth', canManage, async (req, reply) => {
    const row = await govTables.addPhilhealth(req, PhilhealthRateInput.parse(req.body));
    return reply.status(201).send({ id: row.id });
  });

  app.post('/rates/pagibig', canManage, async (req, reply) => {
    const row = await govTables.addPagibig(req, PagibigRateInput.parse(req.body));
    return reply.status(201).send({ id: row.id });
  });

  app.post('/rates/minimum-wages', canManage, async (req, reply) => {
    const ids = await govTables.addMinimumWage(req, MinimumWageInput.parse(req.body));
    return reply.status(201).send({ ids });
  });

  app.put('/rates/philhealth/:id', canManage, async (req) => govTables.correctPhilhealth(req, idParam(req.params), PhilhealthRateInput.parse(req.body)));
  app.delete('/rates/philhealth/:id', canManage, async (req) => govTables.deletePhilhealth(req, idParam(req.params)));
  app.put('/rates/pagibig/:id', canManage, async (req) => govTables.correctPagibig(req, idParam(req.params), PagibigRateInput.parse(req.body)));
  app.delete('/rates/pagibig/:id', canManage, async (req) => govTables.deletePagibig(req, idParam(req.params)));
  app.put('/rates/minimum-wages/:id', canManage, async (req) => govTables.correctMinimumWage(req, idParam(req.params), MinimumWageUpdateInput.parse(req.body)));
  app.delete('/rates/minimum-wages/:id', canManage, async (req) => govTables.deleteMinimumWage(req, idParam(req.params)));

  app.get('/holidays', signedIn, async (req) => govTables.holidays(YearQuery.parse(req.query).year));

  app.post('/holidays', canManage, async (req, reply) => {
    const created = await govTables.addHoliday(req, HolidayInput.parse(req.body));
    return reply.status(201).send(created);
  });

  app.put('/holidays/:id', canManage, async (req) => govTables.updateHoliday(req, idParam(req.params), HolidayInput.parse(req.body)));
  app.delete('/holidays/:id', canManage, async (req) => govTables.deleteHoliday(req, idParam(req.params)));

  app.get('/settings', signedIn, async () => govTables.settings());
  app.put('/settings', { preHandler: requirePermission('settings.manage') }, async (req) => govTables.updateSettings(req, SettingsInput.parse(req.body)));
};
