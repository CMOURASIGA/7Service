/**
 * Date-only entitlement window. All comparisons use UTC calendar days,
 * independent of the Vercel worker's local timezone.
 */
function dayNumber(isoDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return NaN;
  const value = Date.parse(isoDate + 'T00:00:00.000Z');
  return Number.isFinite(value) ? Math.floor(value / 86400000) : NaN;
}

export function subscriptionInAccessWindow(
  input: {
    status: string;
    startDate: string;
    endDate: string | null;
    graceDays: number | null;
  },
  todayIso: string,
): boolean {
  if (input.status !== 'ACTIVE') return false;
  const today = dayNumber(todayIso);
  const start = dayNumber(input.startDate);
  if (!Number.isFinite(today) || !Number.isFinite(start) || today < start) return false;
  if (input.endDate === null) return true;
  const end = dayNumber(input.endDate);
  const grace = input.graceDays ?? 0;
  if (!Number.isFinite(end) || !Number.isInteger(grace) || grace < 0) return false;
  return today <= end + grace;
}

/**
 * Individual grant validity is evaluated as Brazilian civil dates.
 * A future or expired grant is never authorized even when the parent
 * subscription is active or in its contractual grace period.
 */
export function grantInAccessWindow(
  input: {
    status: string;
    validFrom: string | null;
    validUntil: string | null;
  },
  todayIso: string,
): boolean {
  const today = dayNumber(todayIso);
  if (input.status !== 'ACTIVE' || !Number.isFinite(today)) return false;
  if (input.validFrom !== null) {
    const from = dayNumber(input.validFrom);
    if (!Number.isFinite(from) || today < from) return false;
  }
  if (input.validUntil !== null) {
    const until = dayNumber(input.validUntil);
    if (!Number.isFinite(until) || today > until) return false;
  }
  return true;
}
