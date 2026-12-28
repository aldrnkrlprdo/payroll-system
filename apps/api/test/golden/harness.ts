import ExcelJS from 'exceljs';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { expect } from 'vitest';

// Golden-master harness: calls the real API against a database loaded with the sample data
// (seed + test-data) and compares every response with a recorded snapshot. It pins behaviour
// while the code underneath is restructured. Record with `npm run test:golden -- -u`.

export const APP_URL = 'http://localhost:5180';

/** Values that legitimately differ between runs are replaced before comparing. */
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const VOLATILE_HEADERS = ['content-disposition', 'content-type'];

export function normalize(value: unknown): unknown {
  if (typeof value === 'string') {
    if (ISO_DATETIME.test(value)) return '<datetime>';
    return value.replace(UUID, '<uuid>');
  }
  if (value instanceof Date) return '<datetime>';
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v)]));
  }
  return value;
}

/** Cell values of every sheet, so spreadsheets compare by content rather than bytes. */
async function workbookCells(body: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(body as unknown as ArrayBuffer);
  return wb.worksheets.map((ws) => {
    const rows: unknown[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const values = (row.values as unknown[]).slice(1).map((v) => {
        if (v && typeof v === 'object' && 'result' in (v as object)) return (v as { result: unknown }).result;
        if (v && typeof v === 'object' && 'richText' in (v as object)) return (v as { richText: { text: string }[] }).richText.map((t) => t.text).join('');
        return v;
      });
      rows.push(values);
    });
    return { name: ws.name, rows };
  });
}

export interface Recorded {
  status: number;
  headers: Record<string, unknown>;
  body: unknown;
}

/** What a response is compared by: status, the meaningful headers and the decoded body. */
export async function record(res: Awaited<ReturnType<FastifyInstance['inject']>>): Promise<Recorded> {
  const type = String(res.headers['content-type'] ?? '');
  const headers = Object.fromEntries(VOLATILE_HEADERS.filter((h) => res.headers[h] !== undefined).map((h) => [h, res.headers[h]]));
  let body: unknown;
  if (type.includes('application/json')) body = res.json();
  else if (type.includes('spreadsheetml')) body = await workbookCells(res.rawPayload);
  else if (type.includes('application/pdf')) body = { pdf: res.rawPayload.subarray(0, 5).toString('latin1') === '%PDF-' };
  else if (type.startsWith('text/')) body = res.body;
  else body = { bytes: res.rawPayload.length > 0 };
  return normalize({ status: res.statusCode, headers, body }) as Recorded;
}

export class Client {
  private cookie = '';

  constructor(private readonly app: FastifyInstance) {}

  async login(username: string, password: string) {
    const res = await this.app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: APP_URL }, payload: { username, password } });
    if (res.statusCode !== 200) throw new Error(`login failed: ${res.statusCode} ${res.body}`);
    const set = [res.headers['set-cookie']].flat().find((c) => c?.startsWith('session='));
    this.cookie = set!.split(';')[0]!;
    return res.json();
  }

  request(method: InjectOptions['method'], url: string, payload?: unknown) {
    return this.app.inject({
      method,
      url: `/api${url}`,
      headers: { cookie: this.cookie, origin: APP_URL },
      ...(payload === undefined ? {} : { payload: payload as InjectOptions['payload'] }),
    });
  }

  /** Posts one file as multipart/form-data, in the field "file". */
  upload(url: string, file: { name: string; type: string; data: Buffer }) {
    const boundary = '----golden-master-boundary';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`),
      file.data,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return this.app.inject({
      method: 'POST',
      url: `/api${url}`,
      headers: { cookie: this.cookie, origin: APP_URL, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload,
    });
  }

  async json<T = any>(url: string): Promise<T> {
    const res = await this.request('GET', url);
    if (res.statusCode !== 200) throw new Error(`GET ${url}: ${res.statusCode} ${res.body}`);
    return res.json() as T;
  }
}

type Response = Awaited<ReturnType<FastifyInstance['inject']>>;

/** Compares a response with the snapshot of that name. */
export async function expectRecorded(name: string, res: Response) {
  const recorded = await record(res);
  await expect(JSON.stringify(recorded, null, 2) + '\n').toMatchFileSnapshot(`./__snapshots__/${name}.json`);
  return res;
}

/** Calls the route and compares its response with the snapshot named after it. */
export async function expectGolden(client: Client, name: string, method: InjectOptions['method'], url: string, payload?: unknown) {
  return expectRecorded(name, await client.request(method, url, payload));
}

/** Compares a value computed in the test (not a response) with the snapshot of that name. */
export async function expectValue(name: string, value: unknown) {
  await expect(JSON.stringify(normalize(value), null, 2) + '\n').toMatchFileSnapshot(`./__snapshots__/${name}.json`);
}

export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Appends a row to a template sheet, by column header. */
export function addSheetRow(ws: ExcelJS.Worksheet, cells: Record<string, string | number>) {
  const headers = (ws.getRow(1).values as unknown[]).map((v) => String(v ?? ''));
  const row = ws.getRow(ws.actualRowCount + 1);
  for (const [header, value] of Object.entries(cells)) {
    const col = headers.indexOf(header);
    if (col < 1) throw new Error(`No column "${header}" on ${ws.name}: ${headers.join(', ')}`);
    row.getCell(col).value = value;
  }
  row.commit();
}
