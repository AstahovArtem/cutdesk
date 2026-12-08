import { createApp } from "./app.js";

const PORT = Number(process.env.PORT || 3847);
const HOST = "127.0.0.1";

const { app, db, close } = createApp();

const server = app.listen(PORT, HOST, () => {
  console.log(`[Cutdeck] Backend запущен: http://${HOST}:${PORT}`);
  console.log(`[Cutdeck] SQLite БД: ${db.dbPath}`);
});

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Cutdeck] Получен ${signal}, останавливаем сервер...`);
  server.close(() => {
    close();
    process.exit(0);
  });
  setTimeout(() => {
    close();
    process.exit(1);
  }, 5_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
