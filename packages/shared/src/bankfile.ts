// Bank of Commerce (BOC) payroll upload file, layout version 1.0: a text file of 123-column
// records, a header (523) with the company's mother account and the total, then one detail (503)
// per employee credited.
//
// Columns as the bank takes them: the layout's field table, with the amount 15 columns including
// its centavos and the account padded to 21 to keep the record 123 columns, as in its sample file:
//   001-003 record type   004-006 batch no.   007-010 company code   011-018 upload date mmddyyyy
//   019-026 credit date   027-047 account no., zero-padded to 21   048 product type S or D
//   049-088 name, 40, right justified (the company's on the header, the employee's on a detail)
//   089-103 amount: 15 digits, the last 2 centavos, no decimal point   104-123 twenty zeroes

/** A BOC account number: 12 digits, BBBPPSSSSSSC (branch, product, series, check digit). */
export const BOC_ACCOUNT_LENGTH = 12;

/** Digits of an account number as people type it, e.g. "001-20-123456-7" → "001201234567". */
export const bocAccountDigits = (account: string) => account.replace(/[\s-]/g, '');

/**
 * The product type of a BOC account from its product code (4th digit): 2 is a savings account (S),
 * 0 a current account (D). Null for anything else, or for a malformed account number.
 */
export function bocProductType(account: string): 'S' | 'D' | null {
  const digits = bocAccountDigits(account);
  if (!new RegExp(`^\\d{${BOC_ACCOUNT_LENGTH}}$`).test(digits)) return null;
  return digits[3] === '2' ? 'S' : digits[3] === '0' ? 'D' : null;
}

/** Why an account number can't be credited, or null if it can. */
export function bocAccountProblem(account: string | null | undefined): string | null {
  if (!account?.trim()) return 'No bank account';
  const digits = bocAccountDigits(account);
  if (!new RegExp(`^\\d{${BOC_ACCOUNT_LENGTH}}$`).test(digits)) return `Bank account is not ${BOC_ACCOUNT_LENGTH} digits`;
  if (!bocProductType(digits)) return 'Bank account is not a BOC savings or current account (product code must start with 2 or 0)';
  return null;
}

/** A name as the file takes it: upper case, plain letters (Ñ → N), single spaces, up to 40. */
export function bocName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 .,'&-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

export type BocCredit = { account: string; name: string; centavos: number };

export type BocFileInput = {
  batch: number;
  companyCode: string;
  /** yyyy-mm-dd */
  uploadDate: string;
  /** yyyy-mm-dd */
  creditDate: string;
  motherAccount: string;
  companyName: string;
  credits: BocCredit[];
};

/** Columns of the account number, zero-padded. */
const ACCOUNT_WIDTH = 21;
/** Columns of the amount, centavos included: 13 digits of pesos and 2 of centavos, zero-padded, no decimal point. */
const AMOUNT_WIDTH = 15;
const RECORD_WIDTH = 123;

const mmddyyyy = (iso: string) => `${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(0, 4)}`;

function record(type: '523' | '503', f: BocFileInput, account: string, name: string, centavos: number): string {
  const product = bocProductType(account);
  if (!product) throw new Error(`Not a BOC savings or current account: ${account}`);
  const line =
    type +
    String(f.batch).padStart(3, '0') +
    f.companyCode +
    mmddyyyy(f.uploadDate) +
    mmddyyyy(f.creditDate) +
    bocAccountDigits(account).padStart(ACCOUNT_WIDTH, '0') +
    product +
    bocName(name).padStart(40, ' ') +
    String(centavos).padStart(AMOUNT_WIDTH, '0') +
    '0'.repeat(20);
  if (line.length !== RECORD_WIDTH) throw new Error(`BOC record is ${line.length} columns, not ${RECORD_WIDTH}`);
  return line;
}

/** The upload file name, PYBOCmmdd_ccccbbb.txt, e.g. PYBOC0505_0017001.txt. */
export function bocFileName(f: Pick<BocFileInput, 'uploadDate' | 'companyCode' | 'batch'>): string {
  return `PYBOC${f.uploadDate.slice(5, 7)}${f.uploadDate.slice(8, 10)}_${f.companyCode}${String(f.batch).padStart(3, '0')}.txt`;
}

/** The upload file's text: the header with the total, then a detail per credit, CRLF line ends. */
export function bocPayrollFile(f: BocFileInput): string {
  if (!/^\d{4}$/.test(f.companyCode)) throw new Error('The BOC company code must be 4 digits');
  if (!(Number.isInteger(f.batch) && f.batch >= 1 && f.batch <= 999)) throw new Error('The batch number must be 1 to 999');
  for (const c of f.credits) {
    if (!(Number.isInteger(c.centavos) && c.centavos > 0)) throw new Error(`Amount for ${c.name} must be above 0`);
  }
  const total = f.credits.reduce((n, c) => n + c.centavos, 0);
  const lines = [record('523', f, f.motherAccount, f.companyName, total), ...f.credits.map((c) => record('503', f, c.account, c.name, c.centavos))];
  return lines.join('\r\n') + '\r\n';
}
