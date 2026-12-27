// Maximum version-history snapshots retained per entity. Defaults to 100;
// SYNCEDSPACE_MAX_VERSIONS can set any positive integer or "unlimited"/"0" to
// disable pruning and keep every snapshot (pre-Dec-26 behavior).
export const DEFAULT_VERSION_LIMIT = 100;

export function resolveVersionLimit(
  raw = process.env.SYNCEDSPACE_MAX_VERSIONS,
) {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return DEFAULT_VERSION_LIMIT;
  if (
    value === "unlimited" ||
    value === "all" ||
    value === "off" ||
    value === "0"
  ) {
    return 0;
  }
  const n = Number(value);
  if (Number.isInteger(n) && n > 0) return n;
  return DEFAULT_VERSION_LIMIT;
}
