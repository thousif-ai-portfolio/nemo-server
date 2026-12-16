import { createApp } from './app.ts';
import { connect } from './db.ts';
import { aiConfig } from './nemo.ts';

const port = Number(process.env.PORT ?? 8787);
// On Render the embedded database would be wiped at every restart, so refuse to start without a real one.
if (process.env.RENDER && !process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to your Postgres connection string.');
const db = await connect();
createApp(db).listen(port, () => console.log(`Nemo server on ${port}. Database: ${process.env.DATABASE_URL ? 'Postgres' : 'embedded'}. Answers: ${aiConfig()?.model ?? 'built in'}.`));
