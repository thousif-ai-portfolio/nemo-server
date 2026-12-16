import { createApp } from './app.ts';
import { connect } from './db.ts';
import { aiConfig } from './nemo.ts';

const port = Number(process.env.PORT ?? 8787);
const db = await connect();
createApp(db).listen(port, () => console.log(`Nemo server on ${port}. Database: ${process.env.DATABASE_URL ? 'Postgres' : 'embedded'}. Answers: ${aiConfig()?.model ?? 'built in'}.`));
