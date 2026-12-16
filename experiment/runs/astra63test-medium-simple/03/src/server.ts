import { app } from './app.js'

const port = Number(process.env.PORT)
app.listen(port, () => console.log('Сервис запущен на порту', port))
