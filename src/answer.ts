import { EXPENSE_MATCHERS, LABEL, expenseCategory, incomeCategory } from './categories.ts';
import { affordability, goalMonthly, rupees, type Goal, type Insight, type Profile, type Summary, type Tx } from './finance.ts';
import { findAmounts } from './understand.ts';

export type Mood = 'happy' | 'cheer' | 'worried' | 'thinking' | 'wave';
export type Action = { label: string; detail: string; undo: { method: string; path: string; body?: unknown } };
export type Reply = { text: string; mood: Mood; suggestions: string[]; actions: Action[]; topic?: string };
export type Context = { name: string; today: string; profile: Profile; now: Summary; previous: Summary; txs: Tx[]; goals: Goal[]; insights: Insight[] };
export type Doer = {
  addTx: (t: { kind: 'income' | 'expense'; amount: number; category: string; description: string; date: string }) => Promise<Action>;
  setBudget: (category: string, amount: number) => Promise<Action>;
  addGoal: (g: { name: string; target: number; target_date: string | null }) => Promise<Action>;
  saveToGoal: (goalId: number, amount: number) => Promise<Action>;
  refresh: () => Promise<Context>;
};
export type Turn = { role: string; content: string; meta?: { topic?: string } };

export const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const capital = (s: string) => s.trim().replace(/^./, (c) => c.toUpperCase());
const categoryIn = (text: string) => EXPENSE_MATCHERS.find(([, re]) => re.test(text))?.[0];
const basis = (s: Summary) => (s.incomeIsEstimate ? ' This uses the income you told me, as it has not all been recorded yet.' : '');
const reply = (text: string, mood: Mood = 'happy', suggestions: string[] = [], extra: Partial<Reply> = {}): Reply => ({ text, mood, suggestions, actions: [], ...extra });

const LEFT = 'How much money do I have left this month?';
const MOST = 'Where am I spending most of my money?';
const REDUCE = 'How can I reduce my monthly expenses?';
const SAVE = 'How much should I save from my paycheck?';

/** Built-in brain: answers from the user's own figures with no AI service. Also the fallback when the service is down. */
export async function answer(text: string, ctx: Context, history: Turn[], doer: Doer): Promise<Reply> {
  return (await doSomething(text, ctx, doer)) ?? explain(text, ctx, history);
}

async function doSomething(text: string, ctx: Context, doer: Doer): Promise<Reply | null> {
  const t = text.toLowerCase();
  const amount = findAmounts(text)[0]?.paise;
  if (!amount || /\b(how much|can i|could i|should i|did i|what if)\b/.test(t)) return null;

  if (/\b(spent|paid|bought|log|add(ed)? (an? )?expense)\b/.test(t)) {
    const what = text.match(/\b(?:on|for|at)\s+(?:an?\s+|the\s+|my\s+)?([a-z][\w' ]{1,30})/i)?.[1].replace(/\b(today|yesterday)\b.*/i, '');
    const date = /yesterday/.test(t) ? new Date(Date.parse(ctx.today) - 864e5).toISOString().slice(0, 10) : ctx.today;
    const category = expenseCategory(text);
    const action = await doer.addTx({ kind: 'expense', amount, category, description: what ? capital(what) : LABEL[category], date });
    const { now } = await doer.refresh();
    const c = now.categories.find((x) => x.category === category)!;
    const over = c.left !== null && c.left < 0;
    const budget = c.left === null ? '' : over ? ` That puts you ${rupees(-c.left)} over that budget.` : ` You have ${rupees(c.left)} left in that budget.`;
    return reply(`Done. ${rupees(amount)} is under ${LABEL[category]}.${budget}${now.income ? ` Safe to spend is now ${rupees(now.safePerDay)} a day.` : ''}`, over ? 'worried' : 'happy', [MOST, LEFT], { actions: [action] });
  }
  if (/\b(got|received|earned|credited)\b/.test(t)) {
    const category = incomeCategory(text);
    const action = await doer.addTx({ kind: 'income', amount, category, description: LABEL[category], date: ctx.today });
    const { now } = await doer.refresh();
    return reply(`Nice. I added ${rupees(amount)} as ${LABEL[category].toLowerCase()}. You have ${rupees(now.safe)} safe to spend this month.`, 'cheer', [SAVE], { actions: [action] });
  }
  if (/\bbudget\b/.test(t) && /\b(set|make|change|limit|create|keep)\b/.test(t)) {
    const category = categoryIn(text) ?? 'total';
    const action = await doer.setBudget(category, amount);
    const spent = category === 'total' ? ctx.now.spent : ctx.now.categories.find((c) => c.category === category)!.spent;
    return reply(`Your ${LABEL[category].toLowerCase()} budget is now ${rupees(amount)}. You've used ${rupees(spent)} of it, so ${spent <= amount ? `${rupees(amount - spent)} is left` : `you're already ${rupees(spent - amount)} over`}.`, spent > amount ? 'worried' : 'happy', [REDUCE], { actions: [action] });
  }
  const goal = ctx.goals.find((g) => t.includes(g.name.toLowerCase()));
  if (goal && /\b(save|put|move|add|set aside)\b/.test(t) && /\b(to|in|into|towards?|for)\b/.test(t)) {
    const action = await doer.saveToGoal(goal.id, amount);
    const saved = goal.saved + amount;
    return reply(saved >= goal.target ? `That's it! ${goal.name} is fully funded at ${rupees(saved)}.` : `${rupees(amount)} is in your ${goal.name} jar. That's ${Math.floor((saved / goal.target) * 100)}% of the way there.`, 'cheer', [LEFT], { actions: [action] });
  }
  const fresh = text.match(/\b(?:save|saving)(?: up)?\s+(?:[\w₹,.]+\s+)?for\s+(?:an?\s+|the\s+|my\s+)?([a-z][a-z ]{1,24}?)(?=\s+(?:worth|of|that|costing|by|in|₹|rs|\d)|[.,?]|$)/i);
  if (fresh) {
    const name = capital(fresh[1]);
    const months = +(t.match(/\bin (\d+) months?\b/)?.[1] ?? 0);
    const target_date = months ? new Date(Date.UTC(+ctx.today.slice(0, 4), +ctx.today.slice(5, 7) + months, 0)).toISOString().slice(0, 10) : null;
    const action = await doer.addGoal({ name, target: amount, target_date });
    return reply(`I started a ${name} jar for ${rupees(amount)}.${months ? ` To get there in ${months} months, put aside ${rupees(Math.ceil(amount / months))} a month.` : ' Add a date and I can work out the monthly amount.'}`, 'cheer', [`Put 500 into ${name}`], { actions: [action] });
  }
  return null;
}

function explain(text: string, ctx: Context, history: Turn[]): Reply {
  const t = text.toLowerCase();
  const s = ctx.now;
  const amount = findAmounts(text)[0]?.paise;
  const topic = [...history].reverse().find((h) => h.role === 'assistant')?.meta?.topic;
  const cats = s.categories.filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent);
  const monthTx = ctx.txs.filter((x) => x.kind === 'expense' && x.date.startsWith(s.month));
  const needIncome = () => reply('I need your income before I can work that out. What do you take home each month?', 'thinking', ['I got 50000 salary']);
  const noSpending = () => reply("I don't have any spending recorded for this month yet, so I'd only be guessing. Add an expense or upload a bank statement and I can tell you.", 'thinking', ['I spent 250 on lunch', LEFT]);

  const asked = t.match(/\b(?:in|for|during|of|last|from)\s+(january|february|march|april|may|june|july|august|september|october|november|december)\b/)?.[1];
  if (asked && !amount) {
    const name = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en', { month: 'long', timeZone: 'UTC' });
    if (asked === name(ctx.previous.month).toLowerCase() && ctx.previous.hasData) {
      const c = ctx.previous.categories.find((x) => x.category === categoryIn(text));
      return reply(`In ${name(ctx.previous.month)} you spent ${c ? `${rupees(c.spent)} on ${c.label}` : rupees(ctx.previous.spent)}.`, 'happy', ['Compare this month with last month']);
    }
    if (asked !== name(s.month).toLowerCase()) return reply(`I don't have ${capital(asked)} to hand, so I won't guess. I can talk about this month and last month here. Any earlier month you've added is under Money.`, 'thinking', [MOST]);
  }
  if (/\b(owe|owing|total debt)\b/.test(t)) {
    const paid = s.categories.find((c) => c.category === 'debt')!.spent;
    return reply(`${ctx.profile.debt ? `You told me you owe ${rupees(ctx.profile.debt)} in total.` : "You haven't told me how much you owe, so I can't say."}${paid ? ` I can see ${rupees(paid)} in repayments this month.` : ''}`, 'thinking', ['What are my monthly commitments?']);
  }
  if (/\bafford|should i buy|can i (buy|spend)\b/.test(t) || (topic === 'afford' && amount && t.length < 40)) {
    if (!s.income) return needIncome();
    if (amount) return afford(amount, ctx);
    return reply(s.safe > 0 ? `You have ${rupees(s.safe)} safe to spend this month, about ${rupees(s.safePerDay)} a day.${basis(s)} Tell me a price and I'll check it.` : `Not really. You're ${rupees(-s.safe)} short once bills are covered.${basis(s)}`, s.safe > 0 ? 'thinking' : 'worried', ['Can I afford 3000 for headphones?'], { topic: 'afford' });
  }
  if (/\bsubscription/.test(t) && !/\b(reduce|cut|lower)\b/.test(t)) {
    const items = monthTx.filter((x) => x.category === 'subscriptions');
    const total = items.reduce((a, x) => a + x.amount, 0);
    const planned = ctx.profile.expenses?.subscriptions;
    if (!items.length) return planned ? reply(`Nothing is recorded yet this month. You told me you pay about ${rupees(planned)} a month.`, 'thinking') : reply("I can't see any subscriptions this month.", 'thinking', [MOST]);
    return reply(`${rupees(total)} this month, on ${list(items.map((x) => `${x.description} (${rupees(x.amount)})`))}. Over a year that's ${rupees(total * 12)}. Is there one you haven't opened lately?`, 'thinking', [REDUCE], { topic: 'category' });
  }
  if (/\b(reduce|cut|lower|spend less|save more)\b/.test(t)) {
    const flexible = cats.filter((c) => !['housing', 'debt', 'utilities', 'health'].includes(c.category));
    const pick = flexible.find((c) => c.category === categoryIn(text)) ?? flexible[0];
    if (!pick) return noSpending();
    const biggest = monthTx.filter((x) => x.category === pick.category).sort((a, b) => b.amount - a.amount).slice(0, 2);
    return reply(`Start with ${pick.label.toLowerCase()}: ${rupees(pick.spent)} over ${pick.count} ${pick.count === 1 ? 'payment' : 'payments'}. The largest ${biggest.length > 1 ? 'were' : 'was'} ${list(biggest.map((b) => `${b.description} (${rupees(b.amount)})`))}. Trimming a quarter would free ${rupees(pick.spent / 4)}. Want a budget for it?`, 'thinking', [`Set ${pick.label.toLowerCase()} budget to ${Math.round((pick.spent * 0.75) / 100)}`, 'How much am I spending on subscriptions?'], { topic: 'category' });
  }
  if (/\b(save|saving)\b/.test(t)) {
    if (!s.income) return needIncome();
    const need = ctx.goals.reduce((a, g) => a + goalMonthly(g, ctx.today), 0);
    const room = Math.max(0, s.available - s.billsLeft);
    if (need) return reply(`Your goals need ${rupees(need)} a month. ${need <= room ? `You can cover that: ${rupees(room)} is left after bills.` : `You have ${rupees(room)} left after bills, so a goal date may need to move.`}`, need <= room ? 'happy' : 'worried', [REDUCE]);
    return reply(`After spending and bills, ${rupees(room)} is left this month.${basis(s)} Setting aside ${rupees(room / 2)} would keep half of it free. Is there something you're saving for?`, 'happy', ['Save for an emergency fund of 50000 in 10 months'], { topic: 'save' });
  }
  if (/\b(more than i earn|overspend|beyond my means)\b/.test(t)) {
    if (!s.income) return needIncome();
    return s.spent <= s.income ? reply(`No. You've spent ${rupees(s.spent)} of ${rupees(s.income)} this month.${basis(s)}`, 'happy', [SAVE]) : reply(`Yes, by ${rupees(s.spent - s.income)} this month.`, 'worried', [REDUCE]);
  }
  if (/\b(commitments?|fixed|bills)\b/.test(t)) {
    const planned: Record<string, number> = { ...ctx.profile.expenses, ...(ctx.profile.debtPayment ? { debt: ctx.profile.debtPayment } : {}) };
    const items = ['housing', 'debt', 'utilities', 'subscriptions'].map((c) => [c, Math.max(planned[c] ?? 0, s.categories.find((x) => x.category === c)!.spent)] as const).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    if (!items.length) return reply("You haven't told me about any regular bills yet.", 'thinking', [MOST]);
    return reply(`${list(items.map(([c, v]) => `${LABEL[c]} (${rupees(v)})`))}. ${s.billsLeft ? `About ${rupees(s.billsLeft)} of that is still to come this month.` : 'Everything you planned for looks paid this month.'}`, 'happy', ['Can I afford to spend more this month?']);
  }
  if (/\b(compare|last month|previous month)\b/.test(t)) {
    if (!ctx.previous.hasData) return reply("I don't have last month's spending, so I can't compare. Uploading a statement would fix that.", 'thinking');
    const moves = s.categories.map((c, i) => ({ label: c.label, d: c.spent - ctx.previous.categories[i].spent })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 2).filter((m) => m.d);
    return reply(`So far this month: ${rupees(s.spent)}. All of last month: ${rupees(ctx.previous.spent)}.${moves.length ? ` The biggest differences are ${list(moves.map((m) => `${m.label} (${rupees(Math.abs(m.d))} ${m.d > 0 ? 'more' : 'less'})`))}.` : ''}`, 'happy', [MOST]);
  }
  const cat = categoryIn(text);
  if (cat && (topic || /\b(how much|spend|spent|spending|budget|left|about)\b/.test(t))) {
    const c = s.categories.find((x) => x.category === cat)!;
    if (!c.spent && !c.planned) return reply(`Nothing is recorded under ${c.label} this month.`, 'thinking', [MOST], { topic: 'category' });
    const detail = c.left !== null ? `, ${c.left >= 0 ? `${rupees(c.left)} left of` : `${rupees(-c.left)} over`} your ${rupees(c.budget!)} budget` : c.planned ? `. You estimated ${rupees(c.planned)} a month` : '';
    return reply(`${c.label}: ${rupees(c.spent)} spent this month${detail}.`, c.left !== null && c.left < 0 ? 'worried' : 'happy', [c.budget ? REDUCE : `Set ${c.label.toLowerCase()} budget to ${Math.max(500, Math.round((c.spent || c.planned) / 100))}`], { topic: 'category' });
  }
  if (/\b(where|most|biggest|top|spending|spent|spend)\b/.test(t)) {
    if (!cats.length) return noSpending();
    const top = cats.slice(0, 3);
    return reply(`Mostly ${list(top.map((c) => `${c.label} (${rupees(c.spent)})`))}. That's ${Math.round((top.reduce((a, c) => a + c.spent, 0) / s.spent) * 100)}% of the ${rupees(s.spent)} you've spent this month.`, 'happy', [REDUCE, 'Compare this month with last month'], { topic: 'category' });
  }
  if (/\b(left|remaining|balance|have|safe)\b/.test(t)) {
    if (!s.income) return needIncome();
    const held = s.billsLeft || s.savingsLeft ? ` I've already held back ${list([s.billsLeft ? `${rupees(s.billsLeft)} for bills` : '', s.savingsLeft ? `${rupees(s.savingsLeft)} for your goals` : ''].filter(Boolean))}.` : '';
    return s.safe >= 0 ? reply(`${rupees(s.safe)} is safe to spend, or about ${rupees(s.safePerDay)} a day for ${s.daysLeft} days.${held}${basis(s)}`, 'happy', ['Can I afford 3000 for headphones?', MOST], { topic: 'left' })
      : reply(`You're ${rupees(-s.safe)} short once bills${s.savingsLeft ? ' and goals' : ''} are covered.${basis(s)}`, 'worried', [REDUCE], { topic: 'left' });
  }
  if (/\b(thanks|thank you)\b/.test(t)) return reply('Any time.', 'cheer', [LEFT]);
  if (/\b(hi|hello|hey|namaste)\b/.test(t)) return reply(`Hi${ctx.name ? ` ${ctx.name}` : ''}! Ask about your money, or tell me what you spent and I'll write it down.`, 'wave', [LEFT, 'I spent 250 on lunch']);
  return reply("I didn't catch that one. I can tell you what's left, where your money goes, or whether you can afford something. I can also log spending, set budgets and start savings goals.", 'thinking', [LEFT, 'Can I afford 3000 for headphones?', 'I spent 250 on lunch']);
}

function afford(price: number, ctx: Context): Reply {
  const a = affordability(ctx.now, ctx.goals, price, ctx.today);
  const extra = { topic: 'afford' };
  if (a.verdict === 'no') return reply(`Not this month. It would leave you ${rupees(-a.safeAfter)} short after bills${ctx.now.savingsLeft ? ' and goals' : ''}.${a.goalAtRisk ? ` Your ${a.goalAtRisk} goal would slip.` : ''} You could save up for it instead.`, 'worried', [`Save for a treat of ${Math.round(price / 100)} in 3 months`], extra);
  return reply(`${a.verdict === 'yes' ? 'Yes.' : 'Yes, but it would be tight.'} After ${rupees(price)} you'd have ${rupees(a.safeAfter)} for the rest of the month. That's ${rupees(a.perDayAfter)} a day instead of ${rupees(a.perDayBefore)}.${basis(ctx.now)}`, a.verdict === 'yes' ? 'cheer' : 'thinking', [LEFT], extra);
}
