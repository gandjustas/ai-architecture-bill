import 'dotenv/config';
import { createApp } from './infrastructure/express/app';
import { buildAppDependencies } from './composition';

const deps = buildAppDependencies();
const app = createApp(deps);

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`Сервис управления заказами запущен на порту ${port}`);
});
