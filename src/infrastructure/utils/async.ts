/**
 * Promise-based delay helper shared across infrastructure adapters.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
