import 'server-only';
import { database, settings } from './pix';

// The response is deliberately identical for existing and new accounts.
// The SQL function serializes attempts and never sends to a confirmed account.
export async function maybeInviteGuest(order: string, retry = false): Promise<void> {
  try {
    const db = database();
    const invitation = await db.rpc('cfiscal_begin_guest_invite', {
      p_order: order,
      p_retry: retry,
    });
    if (!invitation.error && typeof invitation.data === 'string') {
      await db.auth.admin.inviteUserByEmail(invitation.data, {
        redirectTo: settings().origin + '/aceitar-convite',
      });
    }
  } catch {
    // Recovery remains available and no private information is logged.
  }
}
