// Keep the delivery and recovery flow available when new sales are paused.
export function guestSalesReleased(): boolean {
  return process.env.CFISCAL_GUEST_FLOW === 'enabled';
}
