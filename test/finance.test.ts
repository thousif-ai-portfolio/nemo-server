import test from 'node:test';
import assert from 'node:assert/strict';
import { affordability, goalMonthly, insights, summarise, type Tx } from '../src/finance.ts';
import { findAmounts, understand } from '../src/understand.ts';

const today = '2026-12-16';
const tx = (o: Partial<Tx>): Tx => ({ id: 1, kind: 'expense', amount: 0, category: 'other', description: '', date: today, source: 'manual', ...o });
const profile = { incomes: [{ id: 'a', source: 'salary', amount: 5_000_000, frequency: 'monthly' as const }], expenses: { housing: 1_200_000, groceries: 500_000, subscriptions: 60_000 } };

test('safe to spend holds back unpaid bills and goal savings', () => {
  const goals = [{ id: 1, name: 'Bike', target: 6_000_000, saved: 0, target_date: '2027-06-30' }];
  const s = summarise({ profile, goals, budgets: [], today, txs: [tx({ amount: 300_000, category: 'food' })] });
  assert.equal(s.billsLeft, 1_260_000);
  assert.equal(s.savingsLeft, 1_000_000);
  assert.equal(s.safe, 5_000_000 - 300_000 - 1_260_000 - 1_000_000);
  assert.equal(s.daysLeft, 16);
  assert.equal(s.safePerDay, Math.floor(s.safe / 16));
  assert.equal(s.incomeIsEstimate, true);
});
test('paying the rent does not change safe to spend', () => {
  const before = summarise({ profile, goals: [], budgets: [], today, txs: [] });
  const after = summarise({ profile, goals: [], budgets: [], today, txs: [tx({ amount: 1_200_000, category: 'housing' })] });
  assert.equal(after.safe, before.safe);
});
test('saving into a goal as planned does not change safe to spend', () => {
  const g = { id: 1, name: 'Bike', target: 6_000_000, saved: 0, target_date: '2027-06-30' };
  const before = summarise({ profile, goals: [g], budgets: [], today, txs: [] });
  const after = summarise({ profile, goals: [{ ...g, saved: 1_000_000 }], budgets: [], today, txs: [tx({ kind: 'saving', amount: 1_000_000, goal_id: 1 })] });
  assert.equal(after.safe, before.safe);
});
test('past months use recorded figures only', () => {
  const s = summarise({ profile, goals: [], budgets: [], today, month: '2026-11', txs: [tx({ kind: 'income', amount: 4_800_000, date: '2026-11-01' })] });
  assert.equal(s.income, 4_800_000);
  assert.equal(s.incomeIsEstimate, false);
});
test('empty account has no invented insights', () => {
  const s = summarise({ profile: {}, goals: [], budgets: [], today, txs: [] });
  assert.deepEqual(insights(s, s, [], []), []);
  assert.equal(affordability(s, [], 100, today).verdict, 'unknown');
});
test('goal without a date asks for nothing', () => assert.equal(goalMonthly({ id: 1, name: 'x', target: 100, saved: 0, target_date: null }, today), 0));

test('amounts in digits, shorthand and words', () => {
  const v = (s: string) => findAmounts(s).map((a) => a.paise / 100);
  assert.deepEqual(v('45k and 1.2 lakh and ₹3,500'), [45000, 120000, 3500]);
  assert.deepEqual(v('fifty thousand rupees'), [50000]);
  assert.deepEqual(v('one lakh twenty five thousand'), [125000]);
  assert.deepEqual(v('twelve hundred'), [1200]);
});
test('unpunctuated speech fills several fields', () => {
  const u = understand("my name is asha I'm 27 and I work as a designer I earn 50 thousand a month rent is 12000 groceries 5k and 649 for netflix");
  assert.equal(u.name, 'Asha');
  assert.equal(u.ageRange, '25-34');
  assert.equal(u.employment, 'Employed');
  assert.equal(u.occupation, 'designer');
  assert.equal(u.incomes?.[0].amount, 5_000_000);
  assert.deepEqual(u.expenses, { housing: 1_200_000, groceries: 500_000, subscriptions: 64_900 });
});
test('amount before the keyword', () => {
  const u = understand('I pay 12000 for rent and 5000 on groceries and 2000 for petrol');
  assert.deepEqual(u.expenses, { housing: 1_200_000, groceries: 500_000, transport: 200_000 });
});
test('savings, debt and a purchase goal', () => {
  const u = understand("I have 80000 in savings I owe 2 lakh and my emi is 6500. I want to save for a bike worth 90000, it's hard to save");
  assert.equal(u.savings, 8_000_000);
  assert.equal(u.debt, 20_000_000);
  assert.equal(u.debtPayment, 650_000);
  assert.deepEqual(u.purchase, { name: 'Bike', target: 9_000_000 });
  assert.ok(u.goals?.includes('Save for something big'));
  assert.ok(u.challenges?.includes('Hard to save'));
});
