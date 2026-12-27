import { migrate, pool } from '../db/db.js';
const done = await migrate();
console.log(done.length ? `Applied: ${done.join(', ')}` : 'The database is up to date.');
await pool.end();
