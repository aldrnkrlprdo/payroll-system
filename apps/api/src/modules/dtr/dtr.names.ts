// Finds the employee behind a name or ID on a third-party DTR (Zen Hours). That system writes
// names its own way ("DELA CRUZ, JUAN P.", "Juan P. dela Cruz", "DELACRUZ J", cut short as
// "VILLAVICE"), so a name is compared word by word with the masterfile's last, first and middle
// names. A match is only taken when one employee fits better than all others; anything less sure
// is left for the uploader to pick. Pure: no database access.

/** Words of a name: accents dropped, uppercase, split on anything that isn't a letter. */
export function nameWords(s: string): string[] {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter(Boolean);
}

/** A name as remembered for a later upload: its words in order ("Dela Cruz, Juan P." → "DELA CRUZ JUAN P"). */
export const nameKey = (s: string) => nameWords(s).join(' ');

/** An employee ID as compared: letters and digits only, uppercase ("a429-001" → "A429001"). */
export const idKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The digits of an ID without leading zeros ("EX-00123" → "123"), for an ID written with another prefix. */
export const idDigits = (s: string) => s.replace(/\D/g, '').replace(/^0+(?=\d)/, '');

/** Words that tag a name rather than spell it: suffixes, ranks, posts. They never count against a match. */
const TAGS = new Set(['JR', 'SR', 'II', 'III', 'IV', 'MR', 'MS', 'MRS', 'SG', 'LG', 'SO', 'OIC', 'SIC', 'SGT', 'GUARD', 'RELIEVER', 'RELIEF']);

/** Letters shortest last names cut short must keep to count: "VILL" for VILLANUEVA, not "VI". */
const MIN_CUT_LAST = 4;

/** Edits (a letter added, dropped, changed, or two swapped) between two words, stopping past max. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
}

export interface NamedEmployee {
  lastName: string;
  firstName: string;
  middleName: string | null;
}

export interface NameScore {
  /** 3: last and first name in full. 2: one of them shortened to an initial or cut short. 1: partial, check it. */
  tier: 1 | 2 | 3;
  /** Agreement on the middle name and other words, to tell apart employees on the same tier. */
  rank: number;
  /** For a partial match, what was missing or misspelled. */
  partial?: string;
}

const better = (a: NameScore, b: NameScore) => a.tier - b.tier || a.rank - b.rank;

/** How well a name as written fits an employee; null when it doesn't. */
export function scoreName(name: string, e: NamedEmployee): NameScore | null {
  const words = nameWords(name);
  const last = nameWords(e.lastName).join('');
  const firsts = nameWords(e.firstName);
  const middles = nameWords(e.middleName ?? '');
  if (!words.length || !last || !firsts.length) return null;
  const initials = [...firsts, ...middles].map((w) => w[0]).join('');

  let best: NameScore | null = null;
  // Any run of consecutive words can be the last name: "DELA CRUZ" and "DELACRUZ" both spell DELACRUZ.
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j <= words.length; j++) {
      const run = words.slice(i, j).join('');
      if (run.length > last.length + 2) break;
      const lastFit =
        run === last
          ? 3
          : j === words.length && run.length >= MIN_CUT_LAST && last.startsWith(run)
            ? 2 // cut short at the end of the name
            : run.length >= 5 && editDistance(run, last, 2) <= (last.length >= 9 ? 2 : 1)
              ? 1 // misspelled
              : 0;
      if (!lastFit) continue;

      let firstFit = 0;
      let rank = 0;
      let leftover = 0;
      words.forEach((w, k) => {
        if (k >= i && k < j) return;
        const final = k === words.length - 1;
        const fit = firsts.includes(w)
          ? 3
          : final && w.length >= 2 && firsts.some((f) => f.startsWith(w))
            ? 2
            : w.length === 1 && firsts.some((f) => f[0] === w)
              ? 1
              : w.length >= 2 && w.length <= 3 && initials.startsWith(w)
                ? 1 // initials run together: "RM" for Ronald M.
                : 0;
        // A lone letter can be both: in "SANTOS, ANA A." the A is the middle initial too.
        const middle = middles.includes(w) || (w.length === 1 && middles.some((m) => m[0] === w));
        if (fit > firstFit) firstFit = fit;
        if (fit || middle) {
          rank += Number(Boolean(fit)) + Number(middle);
        } else if (!TAGS.has(w)) {
          leftover++;
          // A stray initial is someone else's middle initial when the employee has a middle name.
          if (w.length === 1 && middles.length) rank -= 2;
        }
      });
      // Words that fit no part of the name, with nothing for the first name, are another person's.
      if (!firstFit && leftover) continue;
      rank -= leftover;

      const tier =
        lastFit === 3 && firstFit === 3
          ? 3
          : (lastFit === 3 && firstFit >= 1) || (lastFit === 2 && firstFit === 3)
            ? 2
            : // A misspelled last name needs the first name in full.
              lastFit >= 2 || firstFit === 3
              ? 1
              : 0;
      if (!tier) continue;
      const partial =
        tier !== 1
          ? undefined
          : lastFit === 1
            ? 'the last name is spelled differently'
            : lastFit === 2
              ? 'the last name is cut short'
              : 'there is no first name';
      const score: NameScore = { tier, rank, partial };
      if (!best || better(score, best) > 0) best = score;
    }
  }
  return best;
}

export type NameMatch<E> = { employee: E; score: NameScore } | { candidates: E[] };

/**
 * The employee a name belongs to: the one on the best tier, then with the best middle-name fit,
 * then the one `prefer` ranks highest (e.g. assigned to the detachment). Several left over, or
 * none, are returned as candidates (possibly empty) for the uploader to choose from.
 */
export function matchName<E extends NamedEmployee>(name: string, employees: readonly E[], prefer: (e: E) => number): NameMatch<E> {
  const scored = employees.flatMap((employee) => {
    const score = scoreName(name, employee);
    return score ? [{ employee, score }] : [];
  });
  if (!scored.length) return { candidates: [] };
  const top = (list: typeof scored, key: (s: (typeof scored)[number]) => number) => {
    const max = Math.max(...list.map(key));
    return list.filter((s) => key(s) === max);
  };
  let best = top(scored, (s) => s.score.tier);
  best = top(best, (s) => s.score.rank);
  if (best.length > 1) best = top(best, (s) => prefer(s.employee));
  return best.length === 1 ? best[0]! : { candidates: best.map((s) => s.employee) };
}
