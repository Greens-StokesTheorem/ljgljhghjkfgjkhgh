// Response-shape policy for PUT /api/entities/:id.
//
// Default: compact `{ id, updated_at }` (in-repo callers only read updated_at).
// Backward compatibility:
//  - Server-wide: SYNCEDSPACE_PUT_RESPONSE=full (or legacy/representation)
//    restores the old full-entity default for every PUT (and full 409 current).
//  - Per-request opt-in: ?full=1, ?include=content (or all/full/*), or
//    `Prefer: return=representation`.
//  - Per-request opt-out: ?slim=1, ?full=0, or `Prefer: return=minimal`.
export const DEFAULT_PUT_RESPONSE = "slim";

const TRUTHY = new Set(["1", "true", "yes", "on"]);
const FALSY = new Set(["0", "false", "no", "off"]);
const FULL_INCLUDE_VALUES = new Set(["content", "all", "full", "*"]);

function lastQueryValue(value) {
  return Array.isArray(value) ? value[value.length - 1] : value;
}

export function resolveDefaultPutResponse(
  raw = process.env.SYNCEDSPACE_PUT_RESPONSE,
) {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "full" || value === "legacy" || value === "representation") {
    return "full";
  }
  return DEFAULT_PUT_RESPONSE;
}

export function wantsFullPutResponse({
  query = {},
  headers = {},
  rawDefault,
} = {}) {
  // Explicit per-request query flags win over headers and server default.
  const fullVal = String(lastQueryValue(query.full) ?? "")
    .trim()
    .toLowerCase();
  if (TRUTHY.has(fullVal)) return true;
  if (FALSY.has(fullVal)) return false;

  const slimVal = String(lastQueryValue(query.slim) ?? "")
    .trim()
    .toLowerCase();
  if (TRUTHY.has(slimVal)) return false;

  const rawInclude = Array.isArray(query.include)
    ? query.include.join(",")
    : query.include;
  if (
    String(rawInclude ?? "")
      .split(",")
      .some((part) => FULL_INCLUDE_VALUES.has(part.trim().toLowerCase()))
  ) {
    return true;
  }

  const prefer = String(headers?.prefer || "");
  const wantsRepresentation =
    /(?:^|,)\s*return=representation\b/i.test(prefer);
  const wantsMinimal = /(?:^|,)\s*return=minimal\b/i.test(prefer);
  if (wantsMinimal) return false;
  if (wantsRepresentation) return true;

  return resolveDefaultPutResponse(rawDefault) === "full";
}
