import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { connect, type Db } from '../src/db.ts';

// A stand-in for an OpenAI-compatible service: each request takes the next scripted reply.
let script: (object | number)[] = [], seen: any[] = [];
const say = (content: string) => ({ role: 'assistant', content });
const use = (name: string, args: object) => ({ role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const port = (s: Server) => (s.address() as AddressInfo).port;
let ai: Server, app: Server, db: Db;
before(async () => {
  ai = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; }).on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, ...JSON.parse(raw) });
      const next = script.shift() ?? 500;
      if (typeof next === 'number') { res.writeHead(next).end('{}'); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: next }] }));
    });
  }).listen(0);
  Object.assign(process.env, { LLM_BASE_URL: `http://127.0.0.1:${port(ai)}/v1/`, LLM_API_KEY: 'test-key', LLM_MODEL: 'test-model, backup-model' });
  db = await connect('', 'memory');
  app = createApp(db).listen(0);
});
after(async () => { app.close(); ai.close(); await db.close(); });

const call = async (token: string, method: string, path: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${port(app)}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return (await r.json()) as any;
};
const ask = async (replies: (object | number)[]) => {
  script = replies; seen = [];
  const token = (await call('', 'POST', '/auth/guest')).token;
  const { message } = await call(token, 'POST', '/chat', { text: 'I spent 450 on lunch' });
  return { message, token, spent: (await call(token, 'GET', '/summary')).now.spent };
};

test('a plain AI answer is cleaned up and shown', async () => {
  const { message, spent } = await ask([say('You are **fine** today.\nMOOD: cheer | NEXT: What about food?')]);
  assert.deepEqual([message.content, message.meta.mood, message.meta.suggestions, spent], ['You are fine today.', 'cheer', ['What about food?'], 0]);
  assert.deepEqual([seen[0].url, seen[0].auth, seen[0].model], ['/v1/chat/completions', 'Bearer test-key', 'test-model']);
  assert.match(seen[0].messages[0].content, /FACTS/);
});

test('the AI can record an expense, and it can be undone', async () => {
  const { message, token, spent } = await ask([use('add_transaction', { kind: 'expense', amount: 450, category: 'eating-out', description: 'Lunch' }), say('Added.\nMOOD: happy | NEXT: How am I doing?')]);
  assert.equal(spent, 45_000);
  assert.equal(JSON.parse(seen[1].messages.at(-1).content).ok, true);
  const { undo } = message.meta.actions[0];
  await call(token, undo.method, undo.path, undo.body);
  assert.equal((await call(token, 'GET', '/summary')).now.spent, 0);
});

test('a nonsense request from the AI changes nothing', async () => {
  const { message, spent } = await ask([use('add_transaction', { kind: 'expense', amount: -5, category: 'food', description: 'x' }), say('How much was it?')]);
  assert.match(JSON.parse(seen[1].messages.at(-1).content).error, /positive/);
  assert.deepEqual([message.meta.actions, spent], [[], 0]);
});

test('if the AI is down, the built-in answers take over, and nothing is recorded twice', async () => {
  assert.equal((await ask([503])).spent, 45_000);
  assert.equal((await ask([use('add_transaction', { kind: 'expense', amount: 450, category: 'eating-out', description: 'Lunch' }), 503])).spent, 45_000);
});

test('someone under 18 never reaches the AI', async () => {
  script = [say('should not be used')]; seen = [];
  const token = (await call('', 'POST', '/auth/guest')).token;
  await call(token, 'PATCH', '/me', { profile: { ageRange: 'Under 18' } });
  assert.notEqual((await call(token, 'POST', '/chat', { text: 'hello' })).message.content, 'should not be used');
  assert.equal(seen.length, 0);
});

test('a busy AI is tried again with the backup model', async () => {
  const { message } = await ask([503, say('Here now.')]);
  assert.equal(message.content, 'Here now.');
  assert.deepEqual(seen.map((x) => x.model), ['test-model', 'backup-model']);
});

test('a follow-up still works when the AI drops out mid-conversation', async () => {
  const token = (await call('', 'POST', '/auth/guest')).token;
  await call(token, 'PATCH', '/me', { profile: { incomes: [{ source: 'salary', amount: 5_000_000, frequency: 'monthly' }] } });
  script = [say('Yes, you can.')];
  const first = await call(token, 'POST', '/chat', { text: 'Can I afford 3000 for headphones?' });
  const next = await call(token, 'POST', '/chat', { text: 'what about 90000', conversationId: first.conversationId });
  assert.match(next.message.content, /Not this month/);
});

test('the AI is told an unknown debt is unknown, not zero', async () => {
  await ask([say('Hello.')]);
  assert.match(seen[0].messages[0].content, /"total_debt_owed":"not told"/);
});
