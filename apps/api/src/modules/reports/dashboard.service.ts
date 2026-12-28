import {
  AGING_BUCKET_LABELS,
  AgingBucket,
  EmploymentStatus,
  licenseAlert,
} from "@payroll/shared";
import ExcelJS from "exceljs";
import type { Db } from "../../infrastructure/database/prisma.js";
import { isoDate, todayManila } from "../../shared/format.js";
import type { getSettings as GetSettings } from "../../shared/settings.js";
import type { PaymentsService } from "../payments/payments.service.js";
import { round2, summarizePayroll } from "./reports.cost.js";
import {
  employeeScope,
  lineScope,
  rangeLabel,
  type ReportFilter,
  reportRun,
  resolvePeriods,
  scopeLabel,
} from "./reports.filters.js";

// The Reports dashboard: payroll, government shares, billing, receivables and headcount for the
// chosen cut-offs (or year), client and detachment.

const MONEY = "#,##0.00";

interface Deps {
  db: Db;
  getSettings: typeof GetSettings;
  receivables: PaymentsService["receivables"];
}

export function createDashboardService({ db, getSettings, receivables }: Deps) {
  /** Everything the dashboard shows for a filter; the overview report is built from the same figures. */
  async function data(f: ReportFilter) {
    const periods = await resolvePeriods(db, f);
    const today = todayManila();

    const runs = await Promise.all(periods.map((p) => reportRun(db, p.id)));
    const runIds = runs.filter((r) => r !== null).map((r) => r.id);
    const lines = runIds.length
      ? await db.payrollLine.findMany({
          where: { runId: { in: runIds }, ...lineScope(f) },
          select: {
            runId: true,
            employeeId: true,
            grossPay: true,
            totalDeductions: true,
            netPay: true,
            sssEe: true,
            sssEr: true,
            sssEc: true,
            philhealthEe: true,
            philhealthEr: true,
            pagibigEe: true,
            pagibigEr: true,
            withholdingTax: true,
            detachment: {
              select: { name: true, client: { select: { code: true } } },
            },
          },
        })
      : [];

    const statements = await db.billingStatement.findMany({
      where: {
        periodId: { in: periods.map((p) => p.id) },
        status: { not: "VOID" },
        clientId: f.clientId,
        detachmentId: f.detachmentId,
      },
      select: {
        periodId: true,
        status: true,
        wagesTotal: true,
        agencyFeeTotal: true,
        vatAmount: true,
        totalAmount: true,
        client: { select: { code: true, name: true } },
      },
    });
    const billed = (of: typeof statements) =>
      round2(of.reduce((t, s) => t + Number(s.totalAmount), 0));
    const byClient = new Map<
      string,
      { code: string; name: string; total: number }
    >();
    for (const s of statements) {
      const c = byClient.get(s.client.code) ?? {
        code: s.client.code,
        name: s.client.name,
        total: 0,
      };
      c.total += Number(s.totalAmount);
      byClient.set(s.client.code, c);
    }

    const open = await receivables(today, {
      clientId: f.clientId,
      detachmentId: f.detachmentId,
    });
    const buckets = Object.fromEntries(
      AgingBucket.options.map((b) => [b, 0]),
    ) as Record<AgingBucket, number>;
    for (const s of open) if (s.bucket) buckets[s.bucket] += Number(s.balance);

    // Headcount by status ignores the status filter, so every status shows; license alerts follow it.
    const scope = employeeScope({ ...f, status: undefined });
    const [statusCounts, licensed] = await Promise.all([
      db.employee.groupBy({
        by: ["status"],
        where: scope,
        _count: { _all: true },
      }),
      db.employee.findMany({
        where: { ...employeeScope(f), licenseExpiry: { not: null } },
        select: { licenseExpiry: true },
      }),
    ]);
    const alerts = licensed.map((e) =>
      licenseAlert(isoDate(e.licenseExpiry), today),
    );

    return {
      range: rangeLabel(f, periods),
      periods: periods.map((p, i) => ({
        id: p.id,
        code: p.code,
        month: p.code.slice(0, 7),
        endDate: isoDate(p.endDate)!,
        runStatus: runs[i]?.status ?? null,
      })),
      payroll: summarizePayroll(
        periods.map((p, i) => ({ code: p.code, runId: runs[i]?.id ?? null })),
        lines,
      ),
      billing: {
        statements: statements.length,
        drafts: statements.filter((s) => s.status === "DRAFT").length,
        wages: round2(statements.reduce((t, s) => t + Number(s.wagesTotal), 0)),
        agencyFee: round2(
          statements.reduce((t, s) => t + Number(s.agencyFeeTotal), 0),
        ),
        vat: round2(statements.reduce((t, s) => t + Number(s.vatAmount), 0)),
        total: billed(statements),
        perPeriod: periods.map((p) => ({
          code: p.code,
          total: billed(statements.filter((s) => s.periodId === p.id)),
        })),
        byClient: [...byClient.values()]
          .map((c) => ({ ...c, total: round2(c.total) }))
          .sort((a, b) => b.total - a.total),
      },
      receivables: {
        asOf: today,
        statements: open.length,
        total: round2(Object.values(buckets).reduce((t, v) => t + v, 0)),
        overdue: round2(
          Object.entries(buckets).reduce(
            (t, [b, v]) => (b === "CURRENT" ? t : t + v),
            0,
          ),
        ),
        buckets: Object.fromEntries(
          Object.entries(buckets).map(([b, v]) => [b, round2(v)]),
        ) as Record<AgingBucket, number>,
      },
      employees: {
        byStatus: Object.fromEntries(
          EmploymentStatus.options.map((s) => [
            s,
            statusCounts.find((c) => c.status === s)?._count._all ?? 0,
          ]),
        ) as Record<EmploymentStatus, number>,
        licensesExpired: alerts.filter((a) => a === "EXPIRED").length,
        licensesExpiring: alerts.filter((a) => a === "EXPIRING").length,
      },
    };
  }

  return {
    data,

    /** The Overview tab as a workbook: key figures, billed vs labor cost per cut-off, and receivables aging. */
    async overview(f: ReportFilter) {
        const d = await data(f);
        const settings = await getSettings(db);
        const scope = await scopeLabel(db, f);
        const computed = d.periods.filter((p) => p.runStatus).length;
        const title = (name: string) => [
          settings.company.name,
          `${name} — ${d.range}`,
          `${scope} · ${computed} of ${d.periods.length} cut-offs computed`,
        ];
        const wb = new ExcelJS.Workbook();

        const head = (ws: ExcelJS.Worksheet, lines: string[]) => {
          lines.forEach(
            (text, i) =>
              (ws.addRow([text]).font =
                i === 0
                  ? { bold: true, size: 12 }
                  : i === 1
                    ? { bold: true }
                    : {}),
          );
          ws.addRow([]);
        };

        const sum = wb.addWorksheet("Overview");
        head(sum, title("REPORTS OVERVIEW"));
        const p = d.payroll;
        const rows: Array<[string, number | string, string?]> = [
          ["Payroll", ""],
          ["Employees paid", p.employees],
          ["Gross pay", p.grossPay, MONEY],
          ["Deductions", p.deductions, MONEY],
          ["Net pay", p.netPay, MONEY],
          [
            "Employer shares (SSS with EC, PhilHealth, Pag-IBIG)",
            p.employerShares,
            MONEY,
          ],
          ["Labor cost", p.laborCost, MONEY],
          ["", ""],
          ["Billing", ""],
          ["Statements", d.billing.statements],
          ["Wages billed", d.billing.wages, MONEY],
          ["Agency fee", d.billing.agencyFee, MONEY],
          ["VAT", d.billing.vat, MONEY],
          ["Total billed", d.billing.total, MONEY],
          [
            "Billed less labor cost",
            round2(d.billing.total - p.laborCost),
            MONEY,
          ],
          ["", ""],
          [`Receivables as of ${d.receivables.asOf}`, ""],
          ["Unpaid statements", d.receivables.statements],
          ["Outstanding", d.receivables.total, MONEY],
          ["Overdue", d.receivables.overdue, MONEY],
        ];
        for (const [label, value, fmt] of rows) {
          const r = sum.addRow([label, value === "" ? null : value]);
          if (value === "" && label) r.font = { bold: true };
          if (fmt) r.getCell(2).numFmt = fmt;
        }
        sum.getColumn(1).width = 48;
        sum.getColumn(2).width = 18;

        const pc = wb.addWorksheet("Per cut-off");
        head(pc, title("BILLED VS LABOR COST PER CUT-OFF"));
        const pcHead = pc.addRow([
          "Cut-off",
          "Payroll",
          "Employees",
          "Gross pay",
          "Net pay",
          "Employer shares",
          "Labor cost",
          "Billed",
          "Billed less labor cost",
        ]);
        pcHead.font = { bold: true };
        d.payroll.perPeriod.forEach((row, i) => {
          const labor = round2(row.grossPay + row.employerShares);
          const billed = d.billing.perPeriod[i]?.total ?? 0;
          const status = d.periods[i]?.runStatus;
          pc.addRow([
            row.code,
            status === "FINAL"
              ? "Final"
              : status === "DRAFT"
                ? "Draft"
                : "Not computed",
            row.employees,
            row.grossPay,
            row.netPay,
            row.employerShares,
            labor,
            billed,
            round2(billed - labor),
          ]);
        });
        const first = pcHead.number + 1;
        const last = pc.lastRow!.number;
        pc.addRow([
          "TOTAL",
          "",
          "",
          ...["D", "E", "F", "G", "H", "I"].map((c) => ({
            formula: `SUM(${c}${first}:${c}${last})`,
          })),
        ]).font = { bold: true };
        for (let c = 4; c <= 9; c++) {
          pc.getColumn(c).numFmt = MONEY;
          pc.getColumn(c).width = 15;
        }
        pc.getColumn(1).width = 12;
        pc.getColumn(2).width = 13;

        const ag = wb.addWorksheet("Receivables aging");
        head(ag, [
          settings.company.name,
          `RECEIVABLES AGING — as of ${d.receivables.asOf}`,
          scope,
        ]);
        ag.addRow(["Aging", "Balance"]).font = { bold: true };
        for (const b of AgingBucket.options)
          ag.addRow([AGING_BUCKET_LABELS[b], d.receivables.buckets[b]]);
        ag.addRow(["TOTAL", d.receivables.total]).font = { bold: true };
        ag.getColumn(1).width = 16;
        ag.getColumn(2).width = 16;
        ag.getColumn(2).numFmt = MONEY;

        return { filename: `Reports overview ${d.range}.xlsx`, data: Buffer.from(await wb.xlsx.writeBuffer()) };
    },
  };
}

export type DashboardService = ReturnType<typeof createDashboardService>;
