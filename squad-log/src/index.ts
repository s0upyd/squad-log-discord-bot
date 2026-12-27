import { join } from 'node:path';
import { Bot, explainLogin, log } from './bot.ts';
import { loadConfig, SetupError } from './config.ts';
import { Db } from './db.ts';

const dataDir = process.env.SQUAD_LOG_DATA ?? '/data';
const RETRY_MS = 30_000;

let bot: Bot | undefined;
let db: Db | undefined;

async function shutDown(): Promise<void> {
  log('Stopping');
  await Promise.race([bot?.stop(), new Promise((r) => setTimeout(r, 5_000))]);
  db?.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutDown());
process.on('SIGINT', () => void shutDown());

try {
  log('Squad Log starting');
  const config = loadConfig(join(dataDir, 'options.json'));
  db = new Db(join(dataDir, 'squad-log.db'));
  for (;;) {
    bot = new Bot(config, db, dataDir, process.env.SQUAD_LOG_API);
    try {
      await bot.start();
      break;
    } catch (e) {
      const reason = explainLogin(e);
      if (reason instanceof SetupError) throw reason;
      // Most likely the internet isn't up yet, for example after a power cut.
      log(`Couldn't reach Discord (${reason.message}). Trying again in ${RETRY_MS / 1000} seconds.`);
      await bot.client.destroy().catch(() => {});
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  }
} catch (e) {
  log(e instanceof SetupError ? `Setup needed: ${e.message}` : `Stopped: ${(e as Error).stack ?? e}`);
  // Let Node exit by itself once the Discord connection has closed. Calling process.exit()
  // while it is still closing can crash Node on Windows. The timer is a backstop.
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 5_000).unref();
  await bot?.client.destroy().catch(() => {});
  db?.close();
}
