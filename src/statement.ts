import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import { expenseCategory, incomeCategory } from './categories.ts';

export type Draft = { date: string; description: string; amount: number; kind: 'income' | 'expense'; category: string; unsure: boolean };
export class StatementError extends Error {
  code: string;
  constructor(code: 'password' | 'wrong-password' | 'unreadable' | 'scanned' | 'no-transactions', message: string) { super(message); this.code = code; }
}

export async function openPdf(bytes: Uint8Array, password?: string) {
  try {
    return await getDocumentProxy(new Uint8Array(bytes), password ? { password } : undefined);
  } catch (e) {
    if ((e as Error).name === 'PasswordException') throw password
      ? new StatementError('wrong-password', "That password didn't open the file. Banks often use your date of birth or customer ID.")
      : new StatementError('password', 'This statement is locked. Enter the password your bank gave you.');
    throw new StatementError('unreadable', "Nemo couldn't open this file. Download the PDF from your bank again and retry.");
  }
}

export async function previewPng(bytes: Uint8Array, password?: string) {
  const image = await renderPageAsImage(new Uint8Array(bytes), 1, { canvasImport: () => import('@napi-rs/canvas') as never, scale: 1, ...(password ? { password } : {}) } as never);
  return Buffer.from(image).toString('base64');
}

type Cell = { text: string; x: number; right: number; y: number };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DATE = /^(\d{1,2})[\s/.-](\d{1,2}|[A-Za-z]{3,9})[\s/.,-]+(\d{4}|\d{2})\b|^(\d{4})-(\d{2})-(\d{2})\b/;
const MONEY = /^[(+-]?\s*(?:₹|rs\.?|inr)?\s*\d{1,3}(?:,\d{2,3})*(?:\.\d{2})\)?\s*(?:cr|dr)?\.?$|^[(+-]?\s*\d+\.\d{2}\)?\s*(?:cr|dr)?\.?$/i;

export function parseDate(text: string): string | null {
  const m = text.trim().match(DATE);
  if (!m) return null;
  const [y, mo, d] = m[4] ? [+m[4], +m[5], +m[6]] : [m[3].length === 2 ? 2000 + +m[3] : +m[3], /\d/.test(m[2]) ? +m[2] : MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1]];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
const paise = (t: string) => Math.round(parseFloat(t.replace(/[^\d.]/g, '')) * 100);

async function readRows(bytes: Uint8Array, password?: string) {
  const doc = await openPdf(bytes, password);
  const rows: Cell[][] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const { items } = await (await doc.getPage(p)).getTextContent();
    const cells = (items as { str: string; transform: number[]; width: number }[]).filter((i) => i.str?.trim())
      .map((i) => ({ text: i.str.trim(), x: i.transform[4], right: i.transform[4] + i.width, y: i.transform[5] }))
      .sort((a, b) => b.y - a.y || a.x - b.x);
    const page: Cell[][] = [];
    for (const c of cells) {
      const row = page.at(-1);
      if (row && Math.abs(row[0].y - c.y) < 3.5) row.push(c); else page.push([c]);
    }
    for (const row of page) {
      row.sort((a, b) => a.x - b.x);
      // Some PDFs split one word into many pieces. Join pieces that touch.
      const joined: Cell[] = [];
      for (const c of row) {
        const last = joined.at(-1);
        if (last && c.x - last.right < 3.2 && !(MONEY.test(last.text) && MONEY.test(c.text))) { last.text += (c.x - last.right > 0.8 ? ' ' : '') + c.text; last.right = c.right; } else joined.push({ ...c });
      }
      rows.push(joined);
    }
  }
  return rows;
}

const tidy = (d: string) => d
  .replace(/\b(upi|neft|imps|rtgs|pos|ach|ecs|nach|atw|bil|inb|mmt|billpay|onl)\b/gi, ' ').replace(/[A-Z0-9.]+@[a-z]+/gi, ' ')
  .replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/g, ' ').replace(/\b[\dX*]{6,}\b/g, ' ').replace(/[/_|:-]+/g, ' ').replace(/^\s*[a-z]\s+/i, '').replace(/\s+/g, ' ').trim()
  .toLowerCase().replace(/(^|\s)\w/g, (c) => c.toUpperCase()) || d.trim();

export async function parseStatement(bytes: Uint8Array, password?: string) {
  const rows = await readRows(bytes, password);
  if (rows.flat().length < 8) throw new StatementError('scanned', 'This looks like a scanned picture, so there is no text to read. Try the PDF from your bank app or email.');

  type Columns = { debit?: Cell; credit?: Cell; amount?: Cell; balance?: Cell; details?: Cell };
  let columns: Columns = {};
  type Raw = { date: string; description: string; debit?: number; credit?: number; amount?: number; balance?: number; sign?: 'cr' | 'dr'; y: number };
  const raw: Raw[] = [];
  let opening: number | undefined;
  let open = false;

  for (const row of rows) {
    const find = (re: RegExp) => row.find((c) => re.test(c.text));
    const text = row.map((c) => c.text).join(' ');
    const head: Columns = { debit: find(/withdraw|debit|^dr\b|paid out/i), credit: find(/deposit|credit|^cr\b|paid in/i), amount: find(/^(transaction )?amount/i), balance: find(/balance/i), details: find(/descr|narrat|partic|detail|remark/i) };
    if (find(/date/i) && (head.debit || head.credit || head.amount) && !row.some((c) => MONEY.test(c.text))) { columns = head; open = false; continue; }

    const money = row.filter((c) => MONEY.test(c.text));
    if (/opening balance|brought forward|b\/f/i.test(text) && money.length) { opening = paise(money.at(-1)!.text); open = false; continue; }
    if (/closing balance|carried forward|page \d|^total\b|statement summary/i.test(text)) { open = false; continue; }

    const date = parseDate(row[0].text) ?? (row[1] && /^\d{1,4}$/.test(row[0].text) ? parseDate(row[1].text) : null);
    if (date && money.length) {
      const tx: Raw = { date, description: '', y: row[0].y };
      const named = (['debit', 'credit', 'amount', 'balance'] as const).filter((k) => columns[k]);
      const near = (c: Cell, h: Cell) => Math.min(Math.abs(c.right - h.right), Math.abs(c.x - h.x), Math.abs((c.x + c.right) / 2 - (h.x + h.right) / 2));
      money.forEach((c, i) => {
        const value = paise(c.text);
        const key = named.length ? named.reduce((a, b) => (near(c, columns[b]!) < near(c, columns[a]!) ? b : a)) : money.length > 1 && i === money.length - 1 ? 'balance' : 'amount';
        if (value || key === 'balance') tx[key] = value;
        if (key !== 'balance') {
          const s = c.text.match(/(cr|dr)\.?$/i)?.[1].toLowerCase() as 'cr' | 'dr' | undefined;
          if (s) tx.sign = s; else if (/^\s*[(-]/.test(c.text)) tx.sign = 'dr'; else if (/^\s*\+/.test(c.text)) tx.sign = 'cr';
        }
      });
      const flag = row.find((c) => /^(cr|dr)\.?$/i.test(c.text));
      if (flag && !tx.sign) tx.sign = flag.text.slice(0, 2).toLowerCase() as 'cr' | 'dr';
      tx.description = row.filter((c) => !money.includes(c) && c !== flag && !/^\d{1,4}$/.test(c.text)).map((c) => c.text.replace(DATE, '').trim()).filter(Boolean).join(' ');
      raw.push(tx);
      open = true;
    } else if (open && !money.length && !date && raw.length && (!columns.details || row[0].x >= columns.details.x - 25)) {
      const last = raw.at(-1)!;
      if (last.y - row[0].y < 45 && last.y > row[0].y) last.description += ' ' + text; else open = false;
    }
  }

  // Some banks list newest first. Balances only add up in the order they happened.
  if (raw.length > 1 && raw[0].date > raw.at(-1)!.date) raw.reverse();
  let balance = opening;
  const transactions: Draft[] = [];
  for (const r of raw) {
    const amount = r.debit || r.credit || r.amount;
    const moved = balance !== undefined && r.balance !== undefined ? r.balance - balance : undefined;
    if (r.balance !== undefined) balance = r.balance;
    if (!amount) continue;
    const proven = moved !== undefined && Math.abs(moved) === amount;
    const kind = proven ? (moved! > 0 ? 'income' : 'expense') : r.credit && !r.debit ? 'income' : r.debit ? 'expense' : r.sign === 'cr' ? 'income' : r.sign === 'dr' ? 'expense' : incomeCategory(r.description) !== 'other-income' ? 'income' : 'expense';
    const category = kind === 'income' ? incomeCategory(r.description) : expenseCategory(r.description);
    transactions.push({ date: r.date, description: tidy(r.description).slice(0, 80), amount, kind, category, unsure: category === 'other' || category === 'other-income' || (!proven && !r.debit && !r.credit && !r.sign) });
  }
  if (!transactions.length) throw new StatementError('no-transactions', "Nemo opened the file but found no transactions. Check that it's an account statement, not a summary or certificate.");
  return { transactions, summary: summary(transactions) };
}

export function summary(transactions: Draft[]) {
  const months = new Set(transactions.map((t) => t.date.slice(0, 7))).size || 1;
  const total = (k: Draft['kind']) => transactions.filter((t) => t.kind === k).reduce((s, t) => s + t.amount, 0);
  const byCategory: Record<string, number> = {};
  for (const t of transactions) if (t.kind === 'expense') byCategory[t.category] = (byCategory[t.category] ?? 0) + t.amount;
  const salary = transactions.filter((t) => t.kind === 'income' && t.category === 'salary').reduce((s, t) => s + t.amount, 0);
  const dates = transactions.map((t) => t.date).sort();
  return {
    from: dates[0], to: dates.at(-1)!, months, income: total('income'), expenses: total('expense'), byCategory,
    /** Suggested answers for onboarding, as monthly averages. */
    monthly: { salary: Math.round(salary / months), expenses: Object.fromEntries(Object.entries(byCategory).map(([k, v]) => [k, Math.round(v / months)])) },
  };
}
