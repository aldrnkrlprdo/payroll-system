import { pino } from 'pino';
import { config } from '../../config/env.js';

/** Structured JSON logger for processes outside Fastify (the worker, scripts). */
export const logger = pino({ level: config.LOG_LEVEL, base: { service: 'payroll' } });
