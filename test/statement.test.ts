import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDate, parseStatement, previewPng } from '../src/statement.ts';
const pdf = (n: string) => new Uint8Array(readFileSync(new URL(`../samples/${n}.pdf`, import.meta.url)));

test('reads every row, with the right direction and category', async () => {
  const { transactions: t, summary } = await parseStatement(pdf('statement-nov-dec'));
  assert.equal(t.length, 39);
  assert.equal(summary.income, (52000 + 8000 + 212 + 52000) * 100);
  assert.equal(summary.months, 2);
  const by = (s: RegExp) => t.find((x) => s.test(x.description))!;
  assert.equal(by(/salary/i).category, 'salary');
  assert.equal(by(/rent/i).category, 'housing');
  assert.equal(by(/netflix/i).category, 'subscriptions');
  assert.equal(by(/swiggy/i).category, 'food');
  assert.equal(by(/freelance/i).kind, 'income');
  assert.equal(by(/rahul/i).unsure, true);
  assert.equal(t.reduce((s, x) => s + (x.kind === 'income' ? x.amount : -x.amount), 0), summary.income - summary.expenses);
});
test('reads Dr/Cr style statements the same way', async () => {
  const a = await parseStatement(pdf('statement-suffix'));
  assert.equal(a.transactions.length, 25);
  assert.equal(a.summary.income, 6_021_200);
});
test('locked files ask for a password, then open with it', async () => {
  await assert.rejects(parseStatement(pdf('statement-locked')), { code: 'password' });
  await assert.rejects(parseStatement(pdf('statement-locked'), 'nope'), { code: 'wrong-password' });
  assert.equal((await parseStatement(pdf('statement-locked'), 'asha1999')).transactions.length, 25);
});
test('clear errors for pictures and broken files', async () => {
  await assert.rejects(parseStatement(pdf('not-a-statement')), { code: 'scanned' });
  await assert.rejects(parseStatement(new TextEncoder().encode('hello')), { code: 'unreadable' });
});
test('preview is a PNG', async () => assert.ok((await previewPng(pdf('statement-nov-dec'))).startsWith('iVBOR')));
test('dates', () => {
  assert.equal(parseDate('5 Dec 2026'), '2026-12-05');
  assert.equal(parseDate('05/12/26'), '2026-12-05');
  assert.equal(parseDate('45/12/26'), null);
});
