import { loadWorkerConfig } from "@propfirm/config/server";
import { createDatabaseClient } from "@propfirm/database";
import {
  ConfiguredForexFactoryJsonProvider,
  EconomicCalendarIngestion,
  EconomicCalendarScheduler,
  PostgresEconomicCalendarPersistence,
} from "./economic-calendar/index.js";
import { HttpCompetitionRewardApiClient } from "./competition-reward-api.client.js";
import { CompetitionWorker } from "./competition-worker.js";
import { FundedInactivityWorker } from "./funded-inactivity.js";
import { AuthEmailWorker } from "./auth-email-worker.js";
import { PaymentReconciliationWorker } from "./payment-reconciliation-worker.js";

const config = loadWorkerConfig();
const database = createDatabaseClient({ databaseUrl: config.database.url, pool: { max: 2 } });
const feedUrl = process.env["FOREX_FACTORY_FEED_URL"];
const scheduler =
  feedUrl === undefined
    ? null
    : new EconomicCalendarScheduler(
        new EconomicCalendarIngestion(
          new ConfiguredForexFactoryJsonProvider(feedUrl),
          new PostgresEconomicCalendarPersistence(database),
        ),
        15 * 60 * 1_000,
      );
scheduler?.start();
const fundedInactivity = new FundedInactivityWorker(database);
fundedInactivity.start();
const competitions = new CompetitionWorker(
  database,
  new HttpCompetitionRewardApiClient(
    config.internal.apiBaseUrl,
    config.internal.authSecret,
    config.internal.requestTimeoutMilliseconds,
  ),
);
competitions.start();
const authEmail = new AuthEmailWorker(database, config.authEmail);
authEmail.start();
const paymentReconciliation = new PaymentReconciliationWorker(
  config.internal.apiBaseUrl,
  config.internal.authSecret,
  config.internal.requestTimeoutMilliseconds,
  config.paymentReconciliation.intervalMilliseconds,
);
paymentReconciliation.start();

const keepAlive = setInterval(() => undefined, 60_000);

function shutdown(): void {
  scheduler?.stop();
  fundedInactivity.stop();
  competitions.stop();
  authEmail.stop();
  paymentReconciliation.stop();
  clearInterval(keepAlive);
  void database.close();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
