import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../src/app.ts';
import { connect, type Db } from '../src/db.ts';

let server: Server, base = '', db: Db;
before(async () => {
  for (const k of ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL']) delete process.env[k];
  db = await connect(process.env.TEST_DATABASE_URL ?? '', 'memory');
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server.close(); await db.close(); });

const today = new Date().toISOString().slice(0, 10);
const call = async (token: string, method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, 'x-today': today, ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }) }, body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};
const guest = async () => (await call('', 'POST', '/auth/guest')).body.token as string;

test('a guest keeps their data when they sign up, then can log in', async () => {
  const t = await guest();
  await call(t, 'PATCH', '/me', { name: 'Asha', profile: { incomes: [{ source: 'salary', amount: 5_000_000, frequency: 'monthly' }], junk: 1 } });
  const up = await call(t, 'POST', '/auth/signup', { email: 'Asha@Example.com', password: 'longenough' });
  assert.equal(up.status, 200);
  assert.equal(up.body.user.name, 'Asha');
  assert.equal(up.body.user.profile.junk, undefined);
  assert.equal((await call('', 'POST', '/auth/login', { email: 'asha@example.com', password: 'wrong' })).status, 401);
  const login = await call('', 'POST', '/auth/login', { email: 'asha@example.com', password: 'longenough' });
  assert.equal(login.body.user.profile.incomes[0].amount, 5_000_000);
  assert.equal((await call('', 'POST', '/auth/signup', { email: 'asha@example.com', password: 'longenough' })).status, 409);
  await call(login.body.token, 'POST', '/logout');
  assert.equal((await call(login.body.token, 'GET', '/me')).status, 401);
});

test('people cannot read or change each other', async () => {
  const [a, b] = [await guest(), await guest()];
  const { body } = await call(a, 'POST', '/transactions', { kind: 'expense', amount: 5000, category: 'food', description: 'Tea', date: today });
  assert.equal((await call(b, 'DELETE', `/transactions/${body.id}`)).status, 404);
  const g = await call(a, 'POST', '/goals', { name: 'Bike', target: 100000 });
  assert.equal((await call(b, 'POST', `/goals/${g.body.id}/save`, { amount: 100 })).status, 404);
  const c = await call(a, 'POST', '/chat', { text: 'hello' });
  assert.equal((await call(b, 'GET', `/conversations/${c.body.conversationId}`)).status, 404);
  assert.equal((await call('', 'GET', '/summary')).status, 401);
});

test('bad input is refused', async () => {
  const t = await guest();
  for (const body of [{ amount: -5 }, { amount: 1.5 }, { amount: 'x' }, { category: 'nope' }, { date: '2026-02-31' }]) {
    assert.equal((await call(t, 'POST', '/transactions', { kind: 'expense', amount: 100, category: 'food', date: today, ...body })).status, 400);
  }
});

test('statement: upload, read, confirm, and no duplicates the second time', async () => {
  const t = await guest();
  const form = new FormData();
  form.append('file', new Blob([readFileSync(new URL('../samples/statement-nov-dec.pdf', import.meta.url))], { type: 'application/pdf' }), 'nov.pdf');
  const up = await call(t, 'POST', '/statements', form);
  assert.equal(up.body.locked, false);
  const read = await call(t, 'POST', `/statements/${up.body.id}/read`, {});
  assert.equal(read.body.transactions.length, 39);
  assert.equal((await call(await guest(), 'POST', `/statements/${up.body.id}/read`, {})).status, 410);
  assert.deepEqual((await call(t, 'POST', '/statements/confirm', { transactions: read.body.transactions })).body, { added: 39, skipped: 0 });
  assert.deepEqual((await call(t, 'POST', '/statements/confirm', { transactions: read.body.transactions })).body, { added: 0, skipped: 39 });
  const nov = await call(t, 'GET', '/summary?month=2026-11');
  assert.equal(nov.body.now.income, 6_021_200);
  assert.equal(nov.body.transactions.length, 25);
});

test('Nemo answers from real figures, acts, undoes, and follows up', async () => {
  const t = await guest();
  const ask = async (text: string, conversationId?: number) => (await call(t, 'POST', '/chat', { text, conversationId })).body;
  assert.match((await ask('How much money do I have left this month?')).message.content, /need your income/);
  assert.match((await ask('Where am I spending most of my money?')).message.content, /guessing/);
  await call(t, 'PATCH', '/me', { profile: { incomes: [{ source: 'salary', amount: 5_000_000, frequency: 'monthly' }], expenses: { housing: 1_200_000 } } });

  const spent = await ask('I spent 450 on lunch');
  assert.match(spent.message.content, /₹450 is under Eating out/);
  const cid = spent.conversationId;
  const s = (await call(t, 'GET', '/summary')).body.now;
  assert.equal(s.safe, 5_000_000 - 1_200_000 - 45_000);
  assert.match((await ask('Can I afford 3000 for headphones?', cid)).message.content, /₹34,550/);
  assert.match((await ask('what about 90000', cid)).message.content, /Not this month/);
  const { undo } = spent.message.meta.actions[0];
  await call(t, undo.method, undo.path, undo.body);
  assert.equal((await call(t, 'GET', '/summary')).body.now.spent, 0);

  await ask('Set shopping budget to 4000', cid);
  await ask('save 60000 for a bike in 6 months', cid);
  const jar = await ask('Put 5000 into Bike', cid);
  let goal = (await call(t, 'GET', '/summary')).body.goals[0];
  assert.deepEqual([goal.name, goal.target, goal.saved], ['Bike', 6_000_000, 500_000]);
  await call(t, 'DELETE', jar.message.meta.actions[0].undo.path);
  goal = (await call(t, 'GET', '/summary')).body.goals[0];
  assert.equal(goal.saved, 0);
  assert.equal((await call(t, 'GET', `/conversations/${cid}`)).body.messages.length, 12);
  await call(t, 'DELETE', `/conversations/${cid}`);
  assert.equal((await call(t, 'GET', `/conversations/${cid}`)).status, 404);
});

test("questions that mention an amount don't record anything", async () => {
  const t = await guest();
  for (const text of ['how much have I spent on food, more than 500?', 'can I save 5000 for a bike?', 'should I buy shoes I saw for 2000']) await call(t, 'POST', '/chat', { text });
  const s = (await call(t, 'GET', '/summary')).body;
  assert.equal(s.transactions.length + s.goals.length, 0);
});

test('deleting the account removes everything', async () => {
  const t = await guest();
  await call(t, 'POST', '/chat', { text: 'I spent 100 on tea' });
  assert.equal((await call(t, 'DELETE', '/me')).status, 200);
  assert.equal((await call(t, 'GET', '/me')).status, 401);
});

test("the built-in answers don't guess about debt or months they can't see", async () => {
  const t = await guest();
  const ask = async (text: string) => (await call(t, 'POST', '/chat', { text })).body.message.content;
  const far = new Date(Date.parse(today) - 150 * 864e5).toLocaleString('en', { month: 'long', timeZone: 'UTC' });
  assert.match(await ask(`What was my electricity bill in ${far}?`), /won't guess/);
  assert.match(await ask('How much do I owe on my credit card?'), /haven't told me/);
  await call(t, 'PATCH', '/me', { profile: { debt: 2_000_000 } });
  assert.match(await ask('How much do I owe?'), /₹20,000/);
});
