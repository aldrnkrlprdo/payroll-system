import type { Client, expectGolden as ExpectGolden } from './harness.js';

export interface ScenarioContext {
  admin: Client;
  ids: Record<string, number>;
  expectGolden: typeof ExpectGolden;
}

/** Write scenarios, run in order against the shared database after the reads. */
export async function writeScenarios(_ctx: ScenarioContext) {}
