import { COMMITTED, EXPENSE_CATEGORIES, LABEL } from './categories.ts';

// All money is whole paise. Rounding happens once, when a figure is shown.
export type Income = { id: string; source: string; amount: number; frequency: 'weekly' | 'biweekly' | 'monthly' | 'yearly' | 'irregular' };
export type Profile = {
  ageRange?: string; employment?: string; occupation?: string;
  incomes?: Income[]; expenses?: Record<string, number>;
  savings?: number; debt?: number; debtPayment?: number;
  goals?: string[]; challenges?: string[]; step?: number;
};
export type Tx = { id: number; kind: 'income' | 'expense' | 'saving'; amount: number; category: string; description: string; date: string; source: string; goal_id?: number | null };
export type Goal = { id: number; name: string; target: number; saved: number; target_date: string | null };
export type Budget = { category: string; amount: number };

const PER_MONTH = { weekly: 52 / 12, biweekly: 26 / 12, monthly: 1, yearly: 1 / 12, irregular: 1 };
export const monthlyIncome = (p: Profile) => Math.round((p.incomes ?? []).reduce((s, i) => s + i.amount * PER_MONTH[i.frequency], 0));

export const rupees = (paise: number) => {
  const r = Math.round(Math.abs(paise) / 100);
  return (paise < 0 && r ? '-' : '') + '₹' + r.toLocaleString('en-IN');
};
export const daysInMonth = (month: string) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
export const shiftMonth = (month: string, by: number) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1 + by, 1)).toISOString().slice(0, 7);
const monthsUntil = (from: string, to: string) => Math.max(1, (+to.slice(0, 4) - +from.slice(0, 4)) * 12 + +to.slice(5, 7) - +from.slice(5, 7));

/** What a goal needs each month to land on its date. Goals without a date ask for nothing. */
export const goalMonthly = (g: Goal, today: string, savedThisMonth = 0) => {
  if (!g.target_date || g.saved >= g.target) return 0;
  return Math.ceil((g.target - g.saved + savedThisMonth) / monthsUntil(today, g.target_date));
};

export type Insight = { id: string; tone: 'good' | 'watch' | 'info'; title: string; body: string; ask: string };
export type Summary = ReturnType<typeof summarise>;

export function summarise(input: { profile: Profile; txs: Tx[]; goals: Goal[]; budgets: Budget[]; today: string; month?: string }) {
  const { profile, txs, goals, budgets, today } = input;
  const month = input.month ?? today.slice(0, 7);
  const isCurrent = month === today.slice(0, 7);
  const inMonth = txs.filter((t) => t.date.startsWith(month));
  const sum = (kind: Tx['kind'], list = inMonth) => list.filter((t) => t.kind === kind).reduce((s, t) => s + t.amount, 0);

  const incomeRecorded = sum('income');
  const incomePlanned = monthlyIncome(profile);
  // Before payday the plan is the best guess; after it, what actually arrived wins.
  const incomeIsEstimate = isCurrent && incomePlanned > incomeRecorded;
  const income = incomeIsEstimate ? incomePlanned : incomeRecorded;

  const spent = sum('expense');
  const savedThisMonth = sum('saving');
  const planned: Record<string, number> = { ...profile.expenses, ...(profile.debtPayment ? { debt: profile.debtPayment } : {}) };

  const categories = EXPENSE_CATEGORIES.map((category) => {
    const list = inMonth.filter((t) => t.kind === 'expense' && t.category === category);
    const spentHere = list.reduce((s, t) => s + t.amount, 0);
    const budget = budgets.find((b) => b.category === category)?.amount ?? null;
    return { category, label: LABEL[category], spent: spentHere, count: list.length, planned: planned[category] ?? 0, budget, left: budget === null ? null : budget - spentHere };
  });

  const billsLeft = isCurrent ? COMMITTED.reduce((s, c) => s + Math.max(0, (planned[c] ?? 0) - (categories.find((x) => x.category === c)?.spent ?? 0)), 0) : 0;
  const savingsPlan = goals.reduce((s, g) => {
    const mine = inMonth.filter((t) => t.kind === 'saving' && t.goal_id === g.id).reduce((a, t) => a + t.amount, 0);
    return s + Math.max(0, goalMonthly(g, today, mine) - mine);
  }, 0);
  const savingsLeft = isCurrent ? savingsPlan : 0;

  const available = income - spent - savedThisMonth;
  const safe = available - billsLeft - savingsLeft;
  const daysLeft = isCurrent ? daysInMonth(month) - +today.slice(8, 10) + 1 : 0;
  const totalBudget = budgets.find((b) => b.category === 'total')?.amount ?? null;

  return {
    month, isCurrent, daysLeft,
    income, incomeRecorded, incomePlanned, incomeIsEstimate,
    spent, savedThisMonth, available, billsLeft, savingsLeft, safe,
    safePerDay: daysLeft ? Math.max(0, Math.floor(safe / daysLeft)) : 0,
    /** 0 to 1: how full the tank is. */
    level: income > 0 ? Math.min(1, Math.max(0, safe / income)) : 0,
    plannedTotal: Object.values(planned).reduce((a, b) => a + b, 0),
    savingsTotal: (profile.savings ?? 0) + goals.reduce((s, g) => s + g.saved, 0),
    debt: profile.debt ?? 0,
    totalBudget, budgetLeft: totalBudget === null ? null : totalBudget - spent,
    categories, hasData: inMonth.length > 0,
  };
}

export function affordability(s: Summary, goals: Goal[], price: number, today: string) {
  const after = s.safe - price;
  const dated = goals.filter((g) => goalMonthly(g, today) > 0);
  return {
    price, safeBefore: s.safe, safeAfter: after,
    perDayBefore: s.safePerDay, perDayAfter: s.daysLeft ? Math.max(0, Math.floor(after / s.daysLeft)) : 0,
    verdict: s.income === 0 ? 'unknown' : after < 0 ? 'no' : after < s.safe * 0.4 ? 'tight' : 'yes',
    goalAtRisk: after < 0 && dated[0] ? dated[0].name : null,
  } as const;
}

/** Plain facts drawn from the data. Nothing here is guessed, so an empty account gets an empty list. */
export function insights(s: Summary, previous: Summary, txs: Tx[], goals: Goal[]): Insight[] {
  const out: Insight[] = [];
  const add = (id: string, tone: Insight['tone'], title: string, body: string, ask: string) => out.push({ id, tone, title, body, ask });
  const spentCats = s.categories.filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent);

  for (const c of s.categories) if (c.budget && c.spent > c.budget) add(`over-${c.category}`, 'watch', `${c.label} is over budget`, `${rupees(c.spent)} spent against ${rupees(c.budget)}, so ${rupees(c.spent - c.budget)} over.`, `How can I cut my ${c.label.toLowerCase()} spending?`);
  for (const c of s.categories) if (c.budget && c.spent <= c.budget && c.spent >= c.budget * 0.8) add(`near-${c.category}`, 'watch', `${c.label} budget is nearly used`, `${rupees(c.budget - c.spent)} left${s.daysLeft ? ` for ${s.daysLeft} days` : ''}.`, `How much ${c.label.toLowerCase()} budget do I have left?`);
  if (s.isCurrent && s.income > 0 && s.safe < 0) add('short', 'watch', 'This month runs short', `After bills and savings you are ${rupees(-s.safe)} short.`, 'How can I reduce my monthly expenses?');
  for (const g of goals) if (g.saved >= g.target) add(`done-${g.id}`, 'good', `${g.name} is fully funded`, `You saved all ${rupees(g.target)}.`, 'What should I save for next?');
  if (spentCats[0] && s.spent > 0) add('top', 'info', `${spentCats[0].label} is your biggest cost`, `${rupees(spentCats[0].spent)}, which is ${Math.round((spentCats[0].spent / s.spent) * 100)}% of what you spent.`, 'Where am I spending most of my money?');
  if (previous.hasData && previous.spent > 0 && !s.isCurrent) {
    const d = s.spent - previous.spent;
    if (Math.abs(d) > previous.spent * 0.1) add('trend', d > 0 ? 'watch' : 'good', d > 0 ? 'You spent more than the month before' : 'You spent less than the month before', `${rupees(Math.abs(d))} ${d > 0 ? 'more' : 'less'} in total.`, 'Compare this month with last month');
  }
  const subs = new Set(txs.filter((t) => t.kind === 'expense' && t.category === 'subscriptions' && t.date.startsWith(s.month)).map((t) => t.description.toLowerCase()));
  const subSpend = s.categories.find((c) => c.category === 'subscriptions')!.spent;
  if (subs.size >= 2) add('subs', 'info', `${subs.size} subscriptions this month`, `Together they cost ${rupees(subSpend)}, or ${rupees(subSpend * 12)} a year.`, 'How much am I spending on subscriptions?');
  if (s.isCurrent && s.safe > 0 && goals.some((g) => g.saved < g.target) && s.daysLeft <= 7) add('sweep', 'good', 'You have money to spare', `${rupees(s.safe)} is still free with ${s.daysLeft} days left. Some of it could go to a goal.`, 'How much should I save from my paycheck?');
  return out.slice(0, 5);
}
