import { createApp } from './app';
import { initDb } from './db';

const port = Number(process.env.PORT || 3000);
initDb().then(() => {
  createApp().listen(port, () => console.log(`listening on ${port}`));
}).catch(e => { console.error(e); process.exit(1); });
