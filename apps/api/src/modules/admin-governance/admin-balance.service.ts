import { Inject, Injectable } from "@nestjs/common";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import type { QueryResultRow } from "@propfirm/database";
import {
  currentAdminAudit,
  acknowledgeExternalAdminAuditEvent,
} from "../../platform/audit/index.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { EngineTradingClient } from "../trading/infrastructure/engine-trading.client.js";
import type { AdminActionContext } from "./admin-governance.service.js";

interface AccountRow extends QueryResultRow {
  id: string;
  user_id: string;
  public_account_id: string;
  balance: string;
  status: string;
  purpose: string;
  currency: string;
  current_floor: string | null;
  daily_floor: string | null;
  open_positions: string;
}

@Injectable()
export class AdminBalanceService {
  constructor(
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Inject(EngineTradingClient) private readonly engine: EngineTradingClient,
  ) {}

  async preview(accountId: string, targetBalance: string) {
    const result = await this.clients.database.query<AccountRow>(
      `SELECT account.id,account.user_id,account.public_account_id,account.balance,
              account.status,account.purpose,account.currency,drawdown.current_floor,
              (SELECT daily_floor FROM daily_risk_states daily
                WHERE daily.trading_account_id=account.id
                ORDER BY broker_trading_day DESC LIMIT 1) AS daily_floor,
              (SELECT count(*)::text FROM positions position
                WHERE position.trading_account_id=account.id AND position.status='OPEN') AS open_positions
         FROM trading_accounts account
         LEFT JOIN drawdown_states drawdown ON drawdown.trading_account_id=account.id
        WHERE account.id=$1`,
      [accountId],
    );
    const account = result.rows[0];
    if (account === undefined) throw new Error("TRADING_ACCOUNT_NOT_FOUND");
    if (account.status !== "ACTIVE" || account.currency !== "USD")
      throw new Error("ACCOUNT_NOT_ACTIVE");
    const snapshot = await this.engine.snapshot({ userId: account.user_id, accountId });
    if (
      snapshot["balance"] !== account.balance ||
      typeof snapshot["floatingPnl"] !== "string" ||
      typeof snapshot["equity"] !== "string" ||
      snapshot["riskAvailability"] !== "AVAILABLE"
    )
      throw new Error("AUTHORITATIVE_RISK_PREVIEW_UNAVAILABLE");
    const target = decimalFromString(targetBalance);
    const delta = target.minus(account.balance);
    return Object.freeze({
      accountId,
      publicAccountId: account.public_account_id,
      status: account.status,
      purpose: account.purpose,
      currency: account.currency,
      currentBalance: account.balance,
      targetBalance: decimalToString(target),
      delta: decimalToString(delta),
      currentEquity: snapshot["equity"],
      floatingPnl: snapshot["floatingPnl"],
      estimatedEquityAfter: decimalToString(target.plus(snapshot["floatingPnl"])),
      openPositions: Number(account.open_positions),
      dailyFloor: account.daily_floor,
      drawdownFloor: account.current_floor,
      warning:
        Number(account.open_positions) > 0
          ? "OPEN POSITIONS EXIST: target balance is closed balance; current equity includes floating P&L"
          : null,
      generatedAt: new Date().toISOString(),
    });
  }

  async execute(
    context: AdminActionContext,
    breakGlassId: string,
    accountId: string,
    input: {
      targetBalance: string;
      expectedBalance: string;
      governanceRequestId: string;
      reason: string;
      reference?: string;
      idempotencyKey: string;
    },
  ) {
    const origin = currentAdminAudit();
    const result = await this.engine.forceSetBalance({
      accountId,
      adminId: context.actorId,
      adminSessionId: context.sessionId,
      breakGlassId,
      governanceRequestId: input.governanceRequestId,
      targetBalance: decimalToString(decimalFromString(input.targetBalance)),
      expectedBalance: decimalToString(decimalFromString(input.expectedBalance)),
      reason: input.reason,
      requestId: context.requestId,
      idempotencyKey: input.idempotencyKey,
      ...(input.reference === undefined ? {} : { reference: input.reference }),
      ...(origin?.ip == null ? {} : { auditIp: origin.ip }),
      ...(origin?.userAgent == null ? {} : { auditUserAgent: origin.userAgent }),
    });
    // O-02: the Engine wrote the admin audit event inside the balance transaction (or it already
    // exists for a replay); the request's audit context is satisfied.
    acknowledgeExternalAdminAuditEvent();
    return result;
  }
}
