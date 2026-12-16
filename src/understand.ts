import { EXPENSE_MATCHERS, incomeCategory } from './categories.ts';
import type { Income, Profile } from './finance.ts';

// Turns spoken or typed sentences into numbers and profile fields, with no AI service needed.
const UNITS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { hundred: 100, thousand: 1e3, k: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, l: 1e5, crore: 1e7, crores: 1e7, cr: 1e7 };
const word = Object.keys(UNITS).join('|');
const scaleWord = 'hundred|thousand|lakhs?|lac|crores?';
const AMOUNT = new RegExp(
  `(?:₹|rs\\.?|inr)?\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k|l|cr|${scaleWord})?\\b(?:\\s*(?:rupees|rs|bucks))?` +
  `|\\b((?:${word})(?:[\\s-]+(?:and\\s+)?(?:${word}|${scaleWord}))*)\\b(?:\\s*(?:rupees|rs|bucks))?`, 'gi');

function wordsToNumber(text: string) {
  let total = 0, current = 0;
  for (const w of text.toLowerCase().split(/[\s-]+/)) {
    if (w in UNITS) current += UNITS[w];
    else if (w === 'hundred') current = (current || 1) * 100;
    else if (w in SCALES) { total += (current || 1) * SCALES[w]; current = 0; }
  }
  return total + current;
}

export type Amount = { paise: number; start: number; end: number; text: string };
export function findAmounts(text: string, min = 0): Amount[] {
  const out: Amount[] = [];
  for (const m of text.matchAll(AMOUNT)) {
    const value = m[1] ? parseFloat(m[1].replace(/,/g, '')) * (m[2] ? SCALES[m[2].toLowerCase()] : 1) : wordsToNumber(m[3]);
    if (value > 0 && value >= min && value < 1e10) out.push({ paise: Math.round(value * 100), start: m.index, end: m.index + m[0].length, text: m[0].trim() });
  }
  return out;
}

type Field = { key: string; re: RegExp };
const FIELDS: Field[] = [
  { key: 'savings', re: /\b(saved|savings?|in the bank|set aside|emergency fund)\b/gi },
  { key: 'debt', re: /\b(owe|total (loan|debt)|outstanding|(loan|debt) of|in debt)\b/gi },
  { key: 'debtPayment', re: /\b(emi|emis|repay\w*|loan payments?)\b/gi },
  { key: 'income', re: /\b(earn\w*|salary|income|make|paid|take home|paycheck|stipend|freelanc\w*|side (income|hustle)|get)\b/gi },
  ...EXPENSE_MATCHERS.filter(([c]) => c !== 'debt').map(([c, re]) => ({ key: `expense:${c}`, re: new RegExp(re.source, 'gi') })),
];
const FREQ: [Income['frequency'], RegExp][] = [['weekly', /\b(a|per|every|each) week|weekly\b/i], ['biweekly', /\b(two weeks|fortnight|biweekly)\b/i], ['yearly', /\b(a|per) (year|annum)|yearly|annual\w*|lpa\b/i], ['irregular', /\b(irregular|varies|not fixed)\b/i]];
const GOALS: [string, RegExp][] = [
  ['Build savings', /\b(build|grow|more|start) (my |up )?(savings|saving)|emergency fund|save more\b/i],
  ['Spend less', /\b(spend less|reduce|cut|stop (wasting|overspending))\b/i],
  ['Manage monthly expenses', /\b(manage|track|control)\b.*\b(expenses?|spending|money)\b/i],
  ['Reduce debt', /\b(pay off|clear|close|reduce)\b.*\b(debts?|loans?|emi|card)\b/i],
  ['Save for something big', /\b(sav(e|ing) (up )?for|buy(ing)? an?)\b/i],
  ['Feel better about money', /\b(wellness|less stress|peace of mind|confident)\b/i],
];
const CHALLENGES: [string, RegExp][] = [
  ['Hard to save', /\b(hard|difficult\w*|can't|cannot|struggl\w*|never)\b.{0,20}\bsav/i],
  ['I spend more than planned', /\b(overspend\w*|spend (too much|more than))\b/i],
  ["Don't know how to split my pay", /\b(allocate|split|divide)\b/i],
  ["Can't keep track of expenses", /\b(track|where (it|my money) goes)\b/i],
  ['No clear plan', /\b(no|don't have an?|without an?) (clear |real )?(plan|idea)\b/i],
];
const JOBS: [string, RegExp][] = [['Student', /\bstudent|studying\b/i], ['Self-employed', /\b(self[- ]employed|freelancer|own (a )?business)\b/i], ['Between jobs', /\b(unemployed|between jobs|looking for (a )?(job|work))\b/i], ['Employed', /\b(work(ing)? (as|at|in|for)|employed|i'?m an? (software|\w+ )?(engineer|developer|teacher|nurse|designer|manager|accountant|doctor|analyst)|salaried)\b/i]];
export const AGE_RANGES = ['Under 18', '18-24', '25-34', '35-44', '45-54', '55+'];
const ageRange = (n: number) => (n < 18 ? AGE_RANGES[0] : n < 25 ? AGE_RANGES[1] : n < 35 ? AGE_RANGES[2] : n < 45 ? AGE_RANGES[3] : n < 55 ? AGE_RANGES[4] : AGE_RANGES[5]);

export type Understood = Profile & { name?: string; purchase?: { name: string; target: number } };

/**
 * Speech has no punctuation, so each amount is matched to the nearest unused keyword:
 * "rent 12000 groceries 5000" looks back, "12000 for rent and 5000 on groceries" looks ahead.
 */
export function understand(text: string): Understood {
  const out: Understood = {};
  const age = text.match(/\b(?:i'?m|i am|age(?:d)?(?: is)?)\s+(\d{2})\b(?!\s*(?:k|thousand|lakh|,|%))/i) ?? text.match(/\b(\d{2})\s*years?\s*old\b/i);
  if (age) out.ageRange = ageRange(+age[1]);
  const name = text.match(/\b(?:my name is|call me|this is|name'?s)\s+([a-z][a-z'-]+)/i);
  if (name) out.name = name[1][0].toUpperCase() + name[1].slice(1);
  const job = JOBS.find(([, re]) => re.test(text));
  if (job) out.employment = job[0];
  const occupation = text.match(/\b(?:work(?:ing)? as|i'?m|i am) an?\s+([a-z ]{3,40}?)(?=\s+(?:and|at|in|with|earning|who|from|my|i)\b|[.,]|$)/i);
  if (occupation && !/student|self|year/i.test(occupation[1])) out.occupation = occupation[1].trim();

  const purchase = text.match(/\b(?:sav(?:e|ing)(?: up)? for|buy(?:ing)?)\s+(?:an?\s+|the\s+|my\s+)?([a-z][a-z ]{1,24}?)(?=\s+(?:worth|for|of|that|which|costing|cost|in|by|it|and|₹|rs|\d)|[.,]|$)/i);
  const amounts = findAmounts(text, 50).filter((a) => !age || a.start !== text.indexOf(age[1], age.index));
  const used = new Set<string>();
  let previousEnd = 0;
  amounts.forEach((a, i) => {
    const nextStart = amounts[i + 1]?.start ?? text.length;
    const hits = (from: number, to: number) => {
      const found: { key: string; at: number }[] = [];
      for (const f of FIELDS) for (const m of text.slice(from, to).matchAll(f.re)) {
        const at = from + m.index;
        if (!used.has(`${at}`)) found.push({ key: f.key, at });
      }
      return found;
    };
    if (purchase && !out.purchase && a.start > purchase.index! && text.slice(purchase.index!, a.start).length < purchase[0].length + 25) {
      out.purchase = { name: purchase[1].trim().replace(/^./, (c) => c.toUpperCase()), target: a.paise };
      previousEnd = a.end;
      return;
    }
    const before = hits(previousEnd, a.start).sort((x, y) => y.at - x.at);
    const after = hits(a.end, nextStart).sort((x, y) => x.at - y.at);
    const aheadFirst = /^\s*(?:(?:a|per|every|each) month|monthly)?\s*(?:for|on|in|as|towards?|goes? to|is|of)\b/i.test(text.slice(a.end));
    const pick = (aheadFirst ? after[0] ?? before[0] : before[0] ?? after[0]);
    previousEnd = a.end;
    if (!pick) return;
    used.add(`${pick.at}`);
    if (pick.key === 'income') {
      const around = text.slice(Math.max(0, pick.at - 25), Math.min(nextStart, a.end + 25));
      const category = incomeCategory(around);
      (out.incomes ??= []).push({ id: `v${i}`, source: category === 'other-income' ? (out.incomes?.length ? 'other-income' : 'salary') : category, amount: a.paise, frequency: FREQ.find(([, re]) => re.test(around))?.[0] ?? 'monthly' });
    } else if (pick.key.startsWith('expense:')) {
      const c = pick.key.slice(8);
      (out.expenses ??= {})[c] = (out.expenses[c] ?? 0) + a.paise;
    } else (out as Record<string, unknown>)[pick.key] = a.paise;
  });
  const goals = GOALS.filter(([, re]) => re.test(text)).map(([g]) => g);
  if (goals.length) out.goals = goals;
  const challenges = CHALLENGES.filter(([, re]) => re.test(text)).map(([c]) => c);
  if (challenges.length) out.challenges = challenges;
  return out;
}
