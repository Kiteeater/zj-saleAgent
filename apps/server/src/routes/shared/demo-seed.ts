export function isDemoSeedEnabled(): boolean {
  return process.env.ENABLE_DEMO_SEED === "1" || process.env.ENABLE_DEMO_SEED === "true";
}
