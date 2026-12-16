import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

// Postgres in production (DATABASE_URL). With no URL, the same SQL runs on an embedded Postgres in ./data.
type Row = Record<string, any>;
type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;

const SCHEMA = `
create table if not exists users (id serial primary key, email text unique, name text not null default '', password text, guest boolean not null default true,
  profile jsonb not null default '{}', settings jsonb not null default '{}', onboarded boolean not null default false, created_at timestamptz not null default now());
create table if not exists sessions (token_hash text primary key, user_id int not null references users(id) on delete cascade, created_at timestamptz not null default now());
create table if not exists goals (id serial primary key, user_id int not null references users(id) on delete cascade, name text not null, target bigint not null, saved bigint not null default 0, target_date text, created_at timestamptz not null default now());
create table if not exists transactions (id serial primary key, user_id int not null references users(id) on delete cascade, kind text not null, amount bigint not null, category text not null, description text not null default '', date text not null, source text not null default 'manual', goal_id int references goals(id) on delete cascade, created_at timestamptz not null default now());
create index if not exists tx_user_date on transactions (user_id, date);
create table if not exists budgets (user_id int not null references users(id) on delete cascade, category text not null, amount bigint not null, primary key (user_id, category));
create table if not exists conversations (id serial primary key, user_id int not null references users(id) on delete cascade, title text not null, updated_at timestamptz not null default now());
create table if not exists messages (id serial primary key, conversation_id int not null references conversations(id) on delete cascade, role text not null, content text not null, meta jsonb not null default '{}', created_at timestamptz not null default now());
`;

export async function connect(url = process.env.DATABASE_URL, dir = process.env.DATA_DIR ?? './data'): Promise<{ q: Query; close: () => Promise<void> }> {
  if (url) {
    pg.types.setTypeParser(20, Number);
    const pool = new pg.Pool({ connectionString: url, max: 5 });
    // Hosted databases pause when idle and drop open connections. Unhandled, that would stop the server; the pool simply reconnects.
    pool.on('error', (e) => console.error('Database connection dropped:', e.message));
    await pool.query(SCHEMA);
    return { q: async (sql, params) => (await pool.query(sql, params)).rows, close: () => pool.end() };
  }
  const lite = new PGlite(dir === 'memory' ? undefined : dir);
  await lite.exec(SCHEMA);
  return { q: async (sql, params) => (await lite.query<Row>(sql, params)).rows, close: () => lite.close() };
}
export type Db = Awaited<ReturnType<typeof connect>>;
