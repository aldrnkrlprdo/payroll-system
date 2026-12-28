import { AddOnRateInput, AddOnRateUpdateInput, BillingRateInput, BillingRateUpdateInput, ClientInput, DetachmentInput } from '@payroll/shared';
import type { FastifyPluginAsync } from 'fastify';
import { requirePermission } from '../../core/auth/index.js';
import { idParam } from '../../core/http/index.js';
import { container } from '../../container.js';

export const clientRoutes: FastifyPluginAsync = async (app) => {
  const clients = container.clients;
  const canRead = requirePermission('clients.read');
  const canWrite = requirePermission('clients.write');

  app.get('/clients', { preHandler: canRead }, async () => clients.list());
  app.get('/detachment-approvers', { preHandler: canRead }, async () => clients.approverChoices());
  app.get('/detachment-uploaders', { preHandler: canRead }, async () => clients.uploaderChoices());
  app.get('/clients/:id', { preHandler: canRead }, async (req) => clients.get(idParam(req.params)));
  app.post('/clients', { preHandler: canWrite }, async (req, reply) => reply.status(201).send(await clients.create(req, ClientInput.parse(req.body))));
  app.put('/clients/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return clients.update(req, id, ClientInput.parse(req.body));
  });
  app.delete('/clients/:id', { preHandler: canWrite }, async (req) => clients.remove(req, idParam(req.params)));

  // ─── Detachments ──────────────────────────────────────────────────────────

  app.post('/clients/:id/detachments', { preHandler: canWrite }, async (req, reply) => {
    const clientId = idParam(req.params);
    return reply.status(201).send(await clients.addDetachment(req, clientId, DetachmentInput.parse(req.body)));
  });
  app.put('/detachments/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return clients.updateDetachment(req, id, DetachmentInput.parse(req.body));
  });
  app.delete('/detachments/:id', { preHandler: canWrite }, async (req) => clients.removeDetachment(req, idParam(req.params)));

  // ─── Billing rates ────────────────────────────────────────────────────────

  app.get('/clients/:id/billing-rates', { preHandler: canRead }, async (req) => clients.billingRates(idParam(req.params)));
  app.post('/clients/:id/billing-rates', { preHandler: canWrite }, async (req, reply) => {
    const clientId = idParam(req.params);
    return reply.status(201).send(await clients.addBillingRate(req, clientId, BillingRateInput.parse(req.body)));
  });
  app.put('/billing-rates/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return clients.updateBillingRate(req, id, BillingRateUpdateInput.parse(req.body));
  });
  app.delete('/billing-rates/:id', { preHandler: canWrite }, async (req) => clients.removeBillingRate(req, idParam(req.params)));

  // ─── Add-on rates ─────────────────────────────────────────────────────────

  app.get('/clients/:id/add-on-rates', { preHandler: canRead }, async (req) => clients.addOns(idParam(req.params)));
  app.post('/clients/:id/add-on-rates', { preHandler: canWrite }, async (req, reply) => {
    const clientId = idParam(req.params);
    return reply.status(201).send(await clients.addAddOn(req, clientId, AddOnRateInput.parse(req.body)));
  });
  app.put('/add-on-rates/:id', { preHandler: canWrite }, async (req) => {
    const id = idParam(req.params);
    return clients.updateAddOn(req, id, AddOnRateUpdateInput.parse(req.body));
  });
  app.delete('/add-on-rates/:id', { preHandler: canWrite }, async (req) => clients.removeAddOn(req, idParam(req.params)));
};
