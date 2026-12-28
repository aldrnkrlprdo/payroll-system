import { D, dec, halfOf, type Dec } from '@payroll/payroll-engine';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../infrastructure/database/prisma.js';

// The parts of a payroll line's SSS: the regular Social Security contribution, the Mandatory
// Provident Fund (MPF, the WISP savings on pay above the regular ceiling), and the employer's EC.

/**
 * A line's SSS by part. Employee: regular + MPF = the SSS deducted (null when it cannot be split);
 * employer: regular + MPF = SSS ER.
 */
export interface SssParts {
  eeRegular: string | null;
  eeMpf: string | null;
  erRegular: string;
  erMpf: string;
  ec: string;
}

type Bracket = { eeRegular: Dec | Prisma.Decimal; eeMpf: Dec | Prisma.Decimal; erMpf: Dec | Prisma.Decimal };
type StoredBracket = Prisma.SssBracketGetPayload<object>;
type Amounts = { sssEe: Dec | Prisma.Decimal; sssEr: Dec | Prisma.Decimal; sssEc: Dec | Prisma.Decimal };

const s = (v: Dec) => v.toFixed(2);
const clamp = (v: Dec, max: Dec) => D.max(0, D.min(v, max));

/**
 * Splits a line's SSS by the bracket it was computed on. `priorMpf` is the MPF the month's 1st
 * cut-off already deducted (zero for the 1st cut-off); null when it is not known, and then only the
 * employer's share is split. `half`: a 1st cut-off, which books half of the bracket's month;
 * `priorErMpf`: the employer's MPF the 1st cut-off booked.
 */
export function splitSss(line: Amounts, bracket: Bracket | null, priorMpf: Dec | null, opts: { half?: boolean; priorErMpf?: Dec } = {}): SssParts | null {
  const ee = dec(line.sssEe.toString());
  const er = dec(line.sssEr.toString());
  const ec = dec(line.sssEc.toString());
  if (!bracket) return null;
  const due = (monthly: Dec | Prisma.Decimal, prior: Dec) => (opts.half ? halfOf(dec(monthly.toString())) : dec(monthly.toString()).minus(prior));
  const erMpf = clamp(due(bracket.erMpf, opts.priorErMpf ?? dec(0)), er);
  const employer = { erRegular: s(er.minus(erMpf)), erMpf: s(erMpf), ec: s(ec) };
  if (priorMpf === null && !ee.isZero()) return { eeRegular: null, eeMpf: null, ...employer };
  const eeMpf = clamp(due(bracket.eeMpf, priorMpf ?? dec(0)), ee);
  return { eeRegular: s(ee.minus(eeMpf)), eeMpf: s(eeMpf), ...employer };
}

type StoredLine = Amounts & { sssBracketId: number | null; details: Prisma.JsonValue };

/** The bracket of a table (brackets with the same start date) a monthly compensation falls in. */
function bracketFor(table: readonly StoredBracket[], compensation: Dec): StoredBracket | undefined {
  const comp = compensation.toDecimalPlaces(2);
  return table.find((b) => comp.gte(b.rangeFrom.toString()) && (b.rangeTo === null || comp.lte(b.rangeTo.toString())));
}

/**
 * SSS parts of stored lines: as recorded when the payroll was computed, else (payrolls computed
 * before parts were recorded) from the line's bracket. The MPF a 2nd cut-off's 1st cut-off deducted
 * is found from the 1st cut-off's basic pay, in the same table.
 */
export async function sssPartsOf<T extends StoredLine & { id: number }>(lines: readonly T[]): Promise<Map<number, SssParts>> {
  const parts = new Map<number, SssParts>();
  const unrecorded = lines.filter((l) => {
    const recorded = (l.details as { sss?: SssParts | null } | null)?.sss;
    if (recorded) parts.set(l.id, recorded);
    return !recorded && l.sssBracketId !== null;
  });
  if (!unrecorded.length) return parts;
  const own = await prisma.sssBracket.findMany({ where: { id: { in: [...new Set(unrecorded.map((l) => l.sssBracketId!))] } } });
  const tables = await prisma.sssBracket.findMany({ where: { effectiveFrom: { in: [...new Set(own.map((b) => b.effectiveFrom))] } }, orderBy: { rangeFrom: 'asc' } });
  const brackets = new Map(own.map((b) => [b.id, b]));
  for (const l of unrecorded) {
    const b = brackets.get(l.sssBracketId!);
    if (!b) continue;
    const firstHalf = (l.details as { firstHalf?: { basicPay: string; sss: string } | null } | null)?.firstHalf;
    let priorMpf: Dec | null = null;
    if (b.eeRegular.plus(b.eeMpf).equals(l.sssEe)) priorMpf = dec(0);
    else if (firstHalf) {
      const first = bracketFor(
        tables.filter((t) => t.effectiveFrom.getTime() === b.effectiveFrom.getTime()),
        dec(firstHalf.basicPay),
      );
      if (first && first.eeRegular.plus(first.eeMpf).equals(firstHalf.sss)) priorMpf = dec(first.eeMpf.toString());
      else if (dec(firstHalf.sss).isZero()) priorMpf = dec(0);
    }
    const split = splitSss(l, b, priorMpf);
    if (split) parts.set(l.id, split);
  }
  return parts;
}
