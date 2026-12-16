import { app, setup } from './app.ts';

await setup();
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`listening on ${port}`));