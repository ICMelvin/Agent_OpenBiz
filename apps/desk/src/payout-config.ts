import { severityConfig } from "./severity-config.js";
import { getNetworkConfig, type NetworkName } from "@bountygate/gateway";

const usdcScale = 1_000_000n;
const maxSqliteInteger = 9_223_372_036_854_775_807n;

export interface PayoutConfig {
  amounts: Record<"low" | "medium" | "high", bigint>;
  nullifierLifetimeCap: bigint;
  globalBudgetCap: bigint;
  maximumPerPayout?: bigint;
  mainnetTotalBudget?: bigint;
}

function parseUsdc(value: string, name: string): bigint {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value)) {
    throw new Error(`${name} must be a non-negative USDC amount with at most six decimals.`);
  }
  const [whole = "0", fractional = ""] = value.split(".");
  const amount = BigInt(whole) * usdcScale + BigInt(fractional.padEnd(6, "0") || "0");
  if (amount <= 0n) throw new Error(`${name} must be greater than zero.`);
  if (amount > maxSqliteInteger) {
    throw new Error(`${name} exceeds the supported USDC amount range.`);
  }
  return amount;
}

export function getPayoutConfig(
  environment: NodeJS.ProcessEnv = process.env,
  networkName: NetworkName = getNetworkConfig(environment.NETWORK).name,
): PayoutConfig {
  const defaults = severityConfig.payout;
  const amounts = {
    low: parseUsdc(environment.PAYOUT_LOW_USDC ?? defaults.amountsUsdc.low, "PAYOUT_LOW_USDC"),
    medium: parseUsdc(
      environment.PAYOUT_MEDIUM_USDC ?? defaults.amountsUsdc.medium,
      "PAYOUT_MEDIUM_USDC",
    ),
    high: parseUsdc(environment.PAYOUT_HIGH_USDC ?? defaults.amountsUsdc.high, "PAYOUT_HIGH_USDC"),
  };
  const nullifierLifetimeCap = parseUsdc(
    environment.PAYOUT_NULLIFIER_LIFETIME_CAP_USDC ?? defaults.nullifierLifetimeCapUsdc,
    "PAYOUT_NULLIFIER_LIFETIME_CAP_USDC",
  );
  let globalBudgetCap = parseUsdc(
    environment.PAYOUT_GLOBAL_BUDGET_CAP_USDC ?? defaults.globalBudgetCapUsdc,
    "PAYOUT_GLOBAL_BUDGET_CAP_USDC",
  );

  if (networkName !== "mainnet") {
    return { amounts, nullifierLifetimeCap, globalBudgetCap };
  }

  const maxValue = environment.MAINNET_MAX_PAYOUT_USDC?.trim();
  if (!maxValue) {
    throw new Error("MAINNET_MAX_PAYOUT_USDC is required when NETWORK=mainnet.");
  }
  const budgetValue = environment.MAINNET_TOTAL_BUDGET_USDC?.trim();
  if (!budgetValue) {
    throw new Error("MAINNET_TOTAL_BUDGET_USDC is required when NETWORK=mainnet.");
  }

  const maximumPerPayout = parseUsdc(maxValue, "MAINNET_MAX_PAYOUT_USDC");
  const mainnetTotalBudget = parseUsdc(budgetValue, "MAINNET_TOTAL_BUDGET_USDC");
  for (const [severity, amount] of Object.entries(amounts)) {
    if (amount > maximumPerPayout) {
      throw new Error(
        `PAYOUT_${severity.toUpperCase()}_USDC exceeds MAINNET_MAX_PAYOUT_USDC.`,
      );
    }
  }
  if (globalBudgetCap > mainnetTotalBudget) globalBudgetCap = mainnetTotalBudget;

  return {
    amounts,
    nullifierLifetimeCap,
    globalBudgetCap,
    maximumPerPayout,
    mainnetTotalBudget,
  };
}

export function formatUsdc(amount: bigint | string): string {
  const value = typeof amount === "string" ? BigInt(amount) : amount;
  const whole = value / usdcScale;
  const fractional = (value % usdcScale).toString().padStart(6, "0").replace(/0+$/, "");
  return fractional ? `${whole}.${fractional}` : whole.toString();
}
