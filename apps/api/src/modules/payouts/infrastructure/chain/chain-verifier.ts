import { decimalFromString } from "@propfirm/shared/decimal";
import type { PayoutRail } from "../../domain/payout-rail.js";
import { normalizeChainAddress, tronAddressToHex, unitsToDecimalString } from "./addresses.js";
import type { ChainLookup } from "./chain-types.js";

export const MISMATCH_REASONS = [
  "TX_NOT_FOUND",
  "UNCONFIRMED_AFTER_GRACE",
  "TX_FAILED",
  "TX_PREDATES_PAYOUT",
  "TOKEN_CONTRACT_MISMATCH",
  "RECIPIENT_MISMATCH",
  "AMOUNT_MISMATCH",
  "SENDER_NOT_FIRM_WALLET",
  "DESTINATION_UNPARSEABLE",
  "TX_REFERENCE_FORMAT_INVALID",
  "NETWORK_UNSUPPORTED",
] as const;

export type MismatchReason = (typeof MISMATCH_REASONS)[number];

export interface TransferExpectation {
  readonly rail: PayoutRail;
  /** The decrypted payout destination, as the trader typed it. */
  readonly destination: string;
  /** Exact asset quantity the operator recorded when marking the payout paid. */
  readonly quantity: string;
  readonly requiredConfirmations: number;
  /** The configured firm wallet, or null to skip the sender check. */
  readonly firmWallet: string | null;
  /** The payout's approval time: a transaction produced before it cannot be this payout's transfer. */
  readonly notBefore: Date;
}

/**
 * Block timestamps are not exact: Bitcoin's may trail real time by up to two hours (median time
 * past), others by seconds. An old transaction pasted for a new payout is days or weeks early, so
 * this slack does not weaken the check.
 */
export const NOT_BEFORE_TOLERANCE_MILLISECONDS = 2 * 60 * 60 * 1000;

/**
 * MATCHED: success, token, recipient, exact amount, sender and confirmations all agree.
 * MISMATCH: the chain contradicts the record (final).
 * PENDING: nothing wrong yet, but the transaction is unknown or not confirmed enough; the caller
 * decides when the grace period turns this into a mismatch.
 */
export interface ChainVerdict {
  readonly outcome: "MATCHED" | "MISMATCH" | "PENDING";
  readonly reason: MismatchReason | "UNCONFIRMED" | null;
  /** Booleans, counts and amounts only: no address, so it can be stored and shown as evidence. */
  readonly evidence: Readonly<Record<string, unknown>>;
}

export class ChainVerificationConfigurationError extends Error {
  override readonly name = "ChainVerificationConfigurationError";
}

function expectedTokenContract(rail: PayoutRail): string | null {
  if (rail.token === null) return null;
  if (rail.chain === "TRON") return tronAddressToHex(rail.token.contract);
  return rail.token.contract.toLowerCase();
}

export function evaluateChainTransfer(
  expectation: TransferExpectation,
  lookup: ChainLookup,
): ChainVerdict {
  const { rail } = expectation;
  const base = {
    chain: rail.chain,
    asset: rail.asset,
    requiredConfirmations: expectation.requiredConfirmations,
    expectedQuantity: decimalFromString(expectation.quantity).toFixed(),
  };
  const recipient = normalizeChainAddress(rail.chain, expectation.destination);
  if (recipient === null) {
    return {
      outcome: "MISMATCH",
      reason: "DESTINATION_UNPARSEABLE",
      evidence: { ...base, found: lookup.found },
    };
  }
  if (!lookup.found) {
    return { outcome: "PENDING", reason: "UNCONFIRMED", evidence: { ...base, found: false } };
  }
  const seen = {
    ...base,
    found: true,
    succeeded: lookup.succeeded,
    confirmations: lookup.confirmations,
    blockHeight: lookup.blockHeight,
    blockTime: lookup.blockTime?.toISOString() ?? null,
  };
  if (!lookup.succeeded) {
    return { outcome: "MISMATCH", reason: "TX_FAILED", evidence: seen };
  }
  // Review M-2: right token, recipient and amount are not enough if the transaction is older than
  // the payout it is claimed to settle. An unconfirmed transaction has no block time yet.
  if (
    lookup.blockTime !== null &&
    lookup.blockTime.getTime() < expectation.notBefore.getTime() - NOT_BEFORE_TOLERANCE_MILLISECONDS
  ) {
    return {
      outcome: "MISMATCH",
      reason: "TX_PREDATES_PAYOUT",
      evidence: { ...seen, notBefore: expectation.notBefore.toISOString() },
    };
  }
  const decimals = rail.token?.decimals ?? 8;
  const token = expectedTokenContract(rail);
  const ofToken = lookup.transfers.filter((transfer) => transfer.tokenContract === token);
  if (ofToken.length === 0) {
    return {
      outcome: "MISMATCH",
      reason: "TOKEN_CONTRACT_MISMATCH",
      evidence: { ...seen, tokenMatched: false, transfersInTransaction: lookup.transfers.length },
    };
  }
  const toRecipient = ofToken.filter((transfer) => transfer.recipient === recipient);
  if (toRecipient.length === 0) {
    return {
      outcome: "MISMATCH",
      reason: "RECIPIENT_MISMATCH",
      evidence: { ...seen, tokenMatched: true, recipientMatched: false },
    };
  }
  const expected = decimalFromString(expectation.quantity);
  const exact = toRecipient.filter((transfer) =>
    decimalFromString(unitsToDecimalString(transfer.amountUnits, decimals)).equals(expected),
  );
  if (exact.length === 0) {
    return {
      outcome: "MISMATCH",
      reason: "AMOUNT_MISMATCH",
      evidence: {
        ...seen,
        tokenMatched: true,
        recipientMatched: true,
        amountMatched: false,
        observedQuantities: toRecipient.map((transfer) =>
          unitsToDecimalString(transfer.amountUnits, decimals),
        ),
      },
    };
  }
  let senderMatched: boolean | null = null;
  if (expectation.firmWallet !== null) {
    const firm = normalizeChainAddress(rail.chain, expectation.firmWallet);
    if (firm === null) {
      throw new ChainVerificationConfigurationError("The configured firm wallet is not valid");
    }
    senderMatched =
      rail.chain === "BTC"
        ? lookup.inputAddresses.includes(firm)
        : exact.some((transfer) => transfer.sender === firm);
    if (!senderMatched) {
      return {
        outcome: "MISMATCH",
        reason: "SENDER_NOT_FIRM_WALLET",
        evidence: {
          ...seen,
          tokenMatched: true,
          recipientMatched: true,
          amountMatched: true,
          senderMatched,
        },
      };
    }
  }
  const matched = {
    ...seen,
    tokenMatched: true,
    recipientMatched: true,
    amountMatched: true,
    senderMatched,
  };
  if (lookup.confirmations < expectation.requiredConfirmations) {
    return { outcome: "PENDING", reason: "UNCONFIRMED", evidence: matched };
  }
  return { outcome: "MATCHED", reason: null, evidence: matched };
}
