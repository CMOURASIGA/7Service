/** Time display only. Never treat browser time as a licensing authority. */
export type CfiscalLicenseClock = {
  authorized: boolean;
  expiresAt: string | null;
  serverNow: string | null;
};

export function remainingSeconds(clock: CfiscalLicenseClock): number | null {
  if (!clock.authorized || !clock.expiresAt || !clock.serverNow) return null;
  const expiry = Date.parse(clock.expiresAt);
  const now = Date.parse(clock.serverNow);
  if (!Number.isFinite(expiry) || !Number.isFinite(now)) return null;
  return Math.max(0, Math.ceil((expiry - now) / 1000));
}

export function formatRemaining(seconds: number | null): string {
  if (seconds === null) return 'Licença não verificada';
  if (seconds <= 0) return 'Licença vencida';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [days ? `${days}d` : '', hours || days ? `${hours}h` : '', `${minutes}min`]
    .filter(Boolean)
    .join(' ');
}
