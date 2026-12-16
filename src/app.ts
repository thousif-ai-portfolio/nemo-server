import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { Action, Context, Doer } from './answer.ts';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, LABEL } from './categories.ts';
import type { Db } from './db.ts';
import { goalMonthly, insights, rupees, shiftMonth, summarise, type Budget, type Goal, type Profile, type Tx } from './finance.ts';
import { aiConfig, chat } from './nemo.ts';
import { openPdf, parseStatement, previewPng, StatementError } from './statement.ts';
import { AGE_RANGES, understand } from './understand.ts';

const hashPassword = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
class HttpError extends Error {
  status: number; code?: string;
  constructor(status: number, message: string, code?: string) { super(message); this.status = status; this.code = code; }
}

// ---- Checks on everything that comes from outside ----
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const amount = (v: unknown, what = 'amount') => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0 || v > 1e12) throw new HttpError(400, `Enter a valid ${what}.`);
  return v;
};
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const id = (v: unknown) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0 || n > 2147483647) throw new HttpError(404, 'Not found.'); return n; };
const cleanTx = (b: any) => {
  const kind = b?.kind === 'income' ? 'income' : 'expense';
  const allowed: readonly string[] = kind === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  if (!allowed.includes(b?.category)) throw new HttpError(400, 'Choose a category.');
  if (!isDate(b?.date)) throw new HttpError(400, 'Enter a valid date.');
  return { kind, amount: amount(b.amount), category: b.category as string, description: str(b.description, 80) || LABEL[b.category], date: b.date } as const;
};
const cleanProfile = (p: any): Profile => {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e12 ? Math.round(v) : undefined);
  const texts = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x, 60)).filter(Boolean).slice(0, 10) : undefined);
  const out: Record<string, unknown> = {};
  if (AGE_RANGES.includes(p.ageRange)) out.ageRange = p.ageRange;
  for (const k of ['employment', 'occupation']) if (typeof p[k] === 'string') out[k] = str(p[k], 60);
  for (const k of ['savings', 'debt', 'debtPayment', 'step']) if (n(p[k]) !== undefined) out[k] = n(p[k]);
  for (const k of ['goals', 'challenges']) if (texts(p[k])) out[k] = texts(p[k]);
  if (Array.isArray(p.incomes)) out.incomes = p.incomes.slice(0, 10).filter((i: any) => n(i?.amount)).map((i: any) => ({ id: str(i.id, 30) || randomBytes(4).toString('hex'), source: str(i.source, 40) || 'salary', amount: n(i.amount), frequency: ['weekly', 'biweekly', 'monthly', 'yearly', 'irregular'].includes(i.frequency) ? i.frequency : 'monthly' }));
  if (p.expenses && typeof p.expenses === 'object') out.expenses = Object.fromEntries(EXPENSE_CATEGORIES.filter((c) => n(p.expenses[c])).map((c) => [c, n(p.expenses[c])]));
  return out as Profile;
};

type Authed = Request & { userId: number; today: string };

export function createApp({ q }: Db) {
  const app = express();
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set({ 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, x-today', 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE' });
    if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  // shortcut: counts live in memory, so use a shared store if this ever runs on more than one server.
  const hits = new Map<string, { n: number; reset: number }>();
  const limit = (name: string, max: number, minutes: number) => (req: Request, _res: Response, next: NextFunction) => {
    const key = `${name}:${req.ip}`, now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + minutes * 60_000 });
    else if (++h.n > max) throw new HttpError(429, 'Too many tries. Wait a few minutes and try again.');
    next();
  };

  const startSession = async (userId: number) => {
    const token = randomBytes(32).toString('base64url');
    await q('insert into sessions (token_hash, user_id) values ($1, $2)', [sha(token), userId]);
    return token;
  };
  const publicUser = (u: any) => ({ id: u.id, name: u.name, email: u.email, guest: u.guest, profile: u.profile, settings: u.settings, onboarded: u.onboarded });
  const userFrom = async (req: Request) => {
    const token = req.get('authorization')?.match(/^Bearer (.+)$/)?.[1];
    return token ? ((await q("select user_id from sessions where token_hash = $1 and created_at > now() - interval '90 days'", [sha(token)]))[0]?.user_id as number | undefined) : undefined;
  };

  app.get('/health', (_req, res) => { res.json({ ok: true, ai: !!aiConfig() }); });

  app.post('/auth/guest', limit('guest', 30, 60), async (_req, res) => {
    const [u] = await q('insert into users default values returning *');
    res.json({ token: await startSession(u.id), user: publicUser(u) });
  });
  // A guest who signs up keeps everything they already entered.
  app.post('/auth/signup', limit('signup', 20, 15), async (req, res) => {
    const email = str(req.body?.email, 200).toLowerCase(), password = req.body?.password, name = str(req.body?.name, 40);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw new HttpError(400, 'Use at least 8 characters for your password.');
    if ((await q('select 1 from users where email = $1', [email])).length) throw new HttpError(409, 'That email already has an account. Log in instead.');
    const salt = randomBytes(16);
    const stored = `${salt.toString('hex')}:${(await hashPassword(password, salt, 64)).toString('hex')}`;
    const guestId = await userFrom(req);
    const [upgraded] = guestId ? await q("update users set email = $1, password = $2, name = case when $3 = '' then name else $3 end, guest = false where id = $4 and guest returning *", [email, stored, name, guestId]) : [];
    const u = upgraded ?? (await q('insert into users (email, password, name, guest) values ($1, $2, $3, false) returning *', [email, stored, name]))[0];
    res.json({ token: await startSession(u.id), user: publicUser(u) });
  });
  app.post('/auth/login', limit('login', 15, 15), async (req, res) => {
    const [u] = await q('select * from users where email = $1', [str(req.body?.email, 200).toLowerCase()]);
    const [salt, hash] = (u?.password ?? `${'0'.repeat(32)}:${'0'.repeat(128)}`).split(':');
    const given = await hashPassword(String(req.body?.password ?? '').slice(0, 200), Buffer.from(salt, 'hex'), 64);
    if (!timingSafeEqual(given, Buffer.from(hash, 'hex')) || !u) throw new HttpError(401, "That email and password don't match.");
    res.json({ token: await startSession(u.id), user: publicUser(u) });
  });

  const api = express.Router();
  api.use(async (req, _res, next) => {
    const userId = await userFrom(req);
    if (!userId) throw new HttpError(401, 'Log in again to continue.', 'signed-out');
    const given = req.get('x-today');
    // The phone knows the user's date. Accept it only when it is within a day of the server's.
    const today = isDate(given) && Math.abs(Date.parse(given) - Date.now()) < 2 * 864e5 ? given : new Date().toISOString().slice(0, 10);
    Object.assign(req, { userId, today });
    next();
  });
  const on = (fn: (req: Authed, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => { res.json((await fn(req as Authed, res)) ?? { ok: true }); };

  const load = async (userId: number, today: string, month?: string) => {
    const [[u], txs, goals, budgets] = await Promise.all([
      q('select * from users where id = $1', [userId]),
      // shortcut: the newest 3000 rows cover years of use, so page this if people import a decade.
      q('select id, kind, amount, category, description, date, source, goal_id from transactions where user_id = $1 order by date desc, id desc limit 3000', [userId]) as Promise<Tx[]>,
      q('select id, name, target, saved, target_date from goals where user_id = $1 order by id', [userId]) as Promise<Goal[]>,
      q('select category, amount from budgets where user_id = $1', [userId]) as Promise<Budget[]>,
    ]);
    const base = { profile: u.profile as Profile, txs, goals, budgets, today };
    const now = summarise({ ...base, month });
    const previous = summarise({ ...base, month: shiftMonth(now.month, -1) });
    return { user: u, txs, goals, budgets, now, previous, insights: insights(now, previous, txs, goals) };
  };
  const context = async (userId: number, today: string): Promise<Context> => {
    const d = await load(userId, today);
    return { name: d.user.name, today, profile: d.user.profile, now: d.now, previous: d.previous, txs: d.txs, goals: d.goals, insights: d.insights };
  };

  api.get('/me', on(async (req) => publicUser((await q('select * from users where id = $1', [req.userId]))[0])));
  api.patch('/me', on(async (req) => {
    const b = req.body ?? {};
    const profile = b.profile && typeof b.profile === 'object' ? cleanProfile(b.profile) : {};
    const settings: Record<string, boolean> = {};
    for (const k of ['budget', 'goals', 'limit', 'summary', 'speak']) if (typeof b.settings?.[k] === 'boolean') settings[k] = b.settings[k];
    const [u] = await q('update users set name = coalesce($2, name), profile = profile || $3::jsonb, settings = settings || $4::jsonb, onboarded = coalesce($5, onboarded) where id = $1 returning *', [req.userId, typeof b.name === 'string' ? str(b.name, 40) : null, JSON.stringify(profile), JSON.stringify(settings), typeof b.onboarded === 'boolean' ? b.onboarded : null]);
    return publicUser(u);
  }));
  api.post('/logout', on(async (req) => { await q('delete from sessions where token_hash = $1', [sha(req.get('authorization')!.slice(7))]); }));
  api.delete('/me', on(async (req) => { await q('delete from users where id = $1', [req.userId]); }));
  api.post('/understand', on(async (req) => understand(str(req.body?.text, 1000))));

  api.get('/summary', on(async (req) => {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month)) ? String(req.query.month) : undefined;
    const d = await load(req.userId, req.today, month);
    return {
      now: d.now, previousSpent: d.previous.spent, insights: d.insights,
      goals: d.goals.map((g) => {
        const put = d.txs.filter((t) => t.goal_id === g.id && t.date.startsWith(req.today.slice(0, 7))).reduce((a, t) => a + t.amount, 0);
        const monthly = goalMonthly(g, req.today, put);
        return { ...g, monthly, due: Math.max(0, monthly - put) };
      }),
      transactions: d.txs.filter((t) => t.date.startsWith(d.now.month)),
      months: [...new Set([req.today.slice(0, 7), ...d.txs.map((t) => t.date.slice(0, 7))])].sort().reverse().slice(0, 24),
    };
  }));

  // ---- Changes. The chat uses these same functions, so the app and Nemo can never disagree. ----
  const addTx = async (userId: number, t: ReturnType<typeof cleanTx>, source = 'manual') => (await q('insert into transactions (user_id, kind, amount, category, description, date, source) values ($1,$2,$3,$4,$5,$6,$7) returning id', [userId, t.kind, t.amount, t.category, t.description, t.date, source]))[0].id as number;
  const setBudget = async (userId: number, category: string, value: number) => {
    const [old] = await q('select amount from budgets where user_id = $1 and category = $2', [userId, category]);
    if (value) await q('insert into budgets (user_id, category, amount) values ($1,$2,$3) on conflict (user_id, category) do update set amount = $3', [userId, category, value]);
    else await q('delete from budgets where user_id = $1 and category = $2', [userId, category]);
    return (old?.amount as number) ?? 0;
  };
  const saveToGoal = async (userId: number, goalId: number, value: number, date: string) => {
    const [g] = await q('update goals set saved = saved + $3 where id = $1 and user_id = $2 returning name', [goalId, userId, value]);
    if (!g) throw new HttpError(404, 'That goal no longer exists.');
    return (await q("insert into transactions (user_id, kind, amount, category, description, date, goal_id) values ($1,'saving',$2,'saving',$3,$4,$5) returning id", [userId, value, g.name, date, goalId]))[0].id as number;
  };

  api.post('/transactions', on(async (req) => ({ id: await addTx(req.userId, cleanTx(req.body)) })));
  api.patch('/transactions/:id', on(async (req) => {
    const t = cleanTx(req.body);
    const rows = await q("update transactions set kind=$3, amount=$4, category=$5, description=$6, date=$7 where id=$1 and user_id=$2 and kind <> 'saving' returning id", [id(req.params.id), req.userId, t.kind, t.amount, t.category, t.description, t.date]);
    if (!rows.length) throw new HttpError(404, 'That entry no longer exists.');
  }));
  api.delete('/transactions/:id', on(async (req) => {
    const [t] = await q('delete from transactions where id = $1 and user_id = $2 returning kind, amount, goal_id', [id(req.params.id), req.userId]);
    if (!t) throw new HttpError(404, 'That entry no longer exists.');
    if (t.kind === 'saving' && t.goal_id) await q('update goals set saved = greatest(0, saved - $2) where id = $1', [t.goal_id, t.amount]);
  }));
  api.put('/budgets/:category', on(async (req) => {
    const c = String(req.params.category);
    if (c !== 'total' && !(EXPENSE_CATEGORIES as readonly string[]).includes(c)) throw new HttpError(400, 'Choose a category.');
    await setBudget(req.userId, c, req.body?.amount === 0 ? 0 : amount(req.body?.amount, 'budget'));
  }));
  const cleanGoal = (b: any) => {
    const name = str(b?.name, 40);
    if (!name) throw new HttpError(400, 'Give your goal a name.');
    return { name, target: amount(b.target, 'target'), target_date: isDate(b.target_date) ? b.target_date : null };
  };
  const addGoal = async (userId: number, g: ReturnType<typeof cleanGoal>) => (await q('insert into goals (user_id, name, target, target_date) values ($1,$2,$3,$4) returning id', [userId, g.name, g.target, g.target_date]))[0].id as number;
  api.post('/goals', on(async (req) => ({ id: await addGoal(req.userId, cleanGoal(req.body)) })));
  api.patch('/goals/:id', on(async (req) => {
    const g = cleanGoal(req.body);
    if (!(await q('update goals set name=$3, target=$4, target_date=$5 where id=$1 and user_id=$2 returning id', [id(req.params.id), req.userId, g.name, g.target, g.target_date])).length) throw new HttpError(404, 'That goal no longer exists.');
  }));
  api.delete('/goals/:id', on(async (req) => { await q('delete from goals where id = $1 and user_id = $2', [id(req.params.id), req.userId]); }));
  api.post('/goals/:id/save', on(async (req) => ({ id: await saveToGoal(req.userId, id(req.params.id), amount(req.body?.amount), req.today) })));

  // ---- Bank statements. The PDF stays in memory for 30 minutes and is never written to disk. ----
  const files = new Map<string, { userId: number; bytes: Uint8Array; expires: number }>();
  setInterval(() => { for (const [k, f] of files) if (f.expires < Date.now()) files.delete(k); }, 60_000).unref();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
  const fileFor = (req: Authed) => {
    const f = files.get(String(req.params.id));
    if (!f || f.userId !== req.userId) throw new HttpError(410, 'That upload has expired. Choose the file again.', 'expired');
    return f;
  };
  const keepFile = async (userId: number, name: string, bytes: Buffer) => {
    if (!bytes.subarray(0, 1024).includes('%PDF')) throw new StatementError('unreadable', 'That file is not a PDF. Choose the PDF statement from your bank.');
    for (const [k, old] of files) if (old.userId === userId) files.delete(k);
    if (files.size >= 8) throw new HttpError(503, 'Nemo is busy reading other statements. Try again in a minute.');
    let locked = false, pages = 0;
    try { pages = (await openPdf(bytes)).numPages; } catch (e) { if ((e as StatementError).code === 'password') locked = true; else throw e; }
    const key = randomBytes(16).toString('hex');
    files.set(key, { userId, bytes: new Uint8Array(bytes), expires: Date.now() + 30 * 60_000 });
    return { id: key, name: str(name, 120), size: bytes.length, pages, locked };
  };
  api.post('/statements', limit('statement', 40, 60), upload.single('file'), on(async (req) => {
    const f = (req as any).file as { buffer: Buffer; originalname: string } | undefined;
    if (!f) throw new HttpError(400, 'Choose a PDF statement.');
    return keepFile(req.userId, f.originalname, f.buffer);
  }));
  // A made-up statement, so anyone can try this without handing over a real one.
  api.post('/statements/sample', limit('statement', 40, 60), on(async (req) => keepFile(req.userId, 'made-up-statement.pdf', await readFile(new URL('../samples/statement-nov-dec.pdf', import.meta.url)))));
  api.post('/statements/:id/preview', on(async (req) => ({ png: await previewPng(fileFor(req).bytes, str(req.body?.password, 100) || undefined) })));
  api.post('/statements/:id/read', on(async (req) => parseStatement(fileFor(req).bytes, str(req.body?.password, 100) || undefined)));
  api.post('/statements/confirm', on(async (req) => {
    const given = Array.isArray(req.body?.transactions) ? req.body.transactions.slice(0, 2000).map(cleanTx) : [];
    if (!given.length) throw new HttpError(400, 'There is nothing to add.');
    // Uploading the same statement twice, or two that overlap, must not double the figures.
    const key = (t: { kind: string; amount: number; date: string; description: string }) => `${t.date}|${t.kind}|${t.amount}|${t.description.toLowerCase()}`;
    const have = new Map<string, number>();
    for (const t of await q("select kind, amount, date, description from transactions where user_id = $1 and source = 'statement'", [req.userId])) have.set(key(t as never), (have.get(key(t as never)) ?? 0) + 1);
    const fresh = given.filter((t: ReturnType<typeof cleanTx>) => { const n = have.get(key(t)) ?? 0; if (n) have.set(key(t), n - 1); return !n; });
    if (fresh.length) await q("insert into transactions (user_id, kind, amount, category, description, date, source) select $1, x.kind, x.amount, x.category, x.description, x.date, 'statement' from jsonb_to_recordset($2::jsonb) as x(kind text, amount bigint, category text, description text, date text)", [req.userId, JSON.stringify(fresh)]);
    for (const [k, f] of files) if (f.userId === req.userId) files.delete(k);
    return { added: fresh.length, skipped: given.length - fresh.length };
  }));

  // ---- Nemo ----
  const ownConversation = async (userId: number, cid: number) => {
    const [c] = await q('select id, title from conversations where id = $1 and user_id = $2', [cid, userId]);
    if (!c) throw new HttpError(404, 'That conversation no longer exists.');
    return c;
  };
  api.get('/conversations', on(async (req) => q('select c.id, c.title, c.updated_at, (select content from messages m where m.conversation_id = c.id order by m.id desc limit 1) as last from conversations c where user_id = $1 order by updated_at desc limit 100', [req.userId])));
  api.get('/conversations/:id', on(async (req) => {
    const c = await ownConversation(req.userId, id(req.params.id));
    return { ...c, messages: await q('select id, role, content, meta from messages where conversation_id = $1 order by id', [c.id]) };
  }));
  api.delete('/conversations/:id', on(async (req) => { await q('delete from conversations where id = $1 and user_id = $2', [id(req.params.id), req.userId]); }));
  api.delete('/conversations', on(async (req) => { await q('delete from conversations where user_id = $1', [req.userId]); }));
  api.post('/chat', limit('chat', 120, 60), on(async (req) => {
    const text = str(req.body?.text, 1000);
    if (!text) throw new HttpError(400, 'Type a message first.');
    const existing = req.body?.conversationId ? await ownConversation(req.userId, id(req.body.conversationId)) : null;
    const history = existing ? (await q('select role, content, meta from messages where conversation_id = $1 order by id desc limit 12', [existing.id])).reverse() : [];
    const doer: Doer = {
      refresh: () => context(req.userId, req.today),
      addTx: async (t): Promise<Action> => ({ label: t.kind === 'income' ? 'Income added' : 'Expense added', detail: `${t.description}, ${rupees(t.amount)}`, undo: { method: 'DELETE', path: `/transactions/${await addTx(req.userId, cleanTx(t), 'nemo')}` } }),
      setBudget: async (c, v) => ({ label: 'Budget set', detail: `${LABEL[c]}, ${rupees(v)}`, undo: { method: 'PUT', path: `/budgets/${c}`, body: { amount: await setBudget(req.userId, c, v) } } }),
      addGoal: async (g) => ({ label: 'Goal started', detail: `${g.name}, ${rupees(g.target)}`, undo: { method: 'DELETE', path: `/goals/${await addGoal(req.userId, cleanGoal(g))}` } }),
      saveToGoal: async (g, v) => ({ label: 'Savings added', detail: rupees(v), undo: { method: 'DELETE', path: `/transactions/${await saveToGoal(req.userId, g, v, req.today)}` } }),
    };
    const r = await chat(text, await context(req.userId, req.today), history as never, doer);
    const cid = existing?.id ?? (await q('insert into conversations (user_id, title) values ($1, $2) returning id', [req.userId, text.length > 48 ? `${text.slice(0, 47)}…` : text]))[0].id;
    await q("insert into messages (conversation_id, role, content) values ($1, 'user', $2)", [cid, text]);
    const meta = { mood: r.mood, suggestions: r.suggestions, actions: r.actions, topic: r.topic };
    const [m] = await q("insert into messages (conversation_id, role, content, meta) values ($1, 'assistant', $2, $3::jsonb) returning id", [cid, r.text, JSON.stringify(meta)]);
    await q('update conversations set updated_at = now() where id = $1', [cid]);
    return { conversationId: cid, message: { id: m.id, role: 'assistant', content: r.text, meta } };
  }));

  app.use(api);
  app.use((_req, _res) => { throw new HttpError(404, 'Not found.'); });
  app.use((e: any, _req: Request, res: Response, _next: NextFunction) => {
    if (e instanceof StatementError) { res.status(422).json({ error: e.message, code: e.code }); return; }
    if (e instanceof HttpError) { res.status(e.status).json({ error: e.message, code: e.code }); return; }
    if (e?.code === 'LIMIT_FILE_SIZE') { res.status(413).json({ error: 'That file is larger than 10 MB. Download a shorter period from your bank.' }); return; }
    if (e?.type?.startsWith?.('entity.')) { res.status(400).json({ error: 'That request could not be read.' }); return; }
    console.error(e);
    res.status(500).json({ error: 'Something broke on our side. Try again.' });
  });
  return app;
}
