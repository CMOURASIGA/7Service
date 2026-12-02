'use server';
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/session';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  syncCommanderRevocation,
  syncCommanderRestoration,
} from '@/lib/integrations/commander-revocation';

/**
 * Explicit recovery of a suspended global identity without an Auth user.
 * Existing company suspensions and historical grants remain unchanged.
 * The subsequent onboarding can reserve a license and send a fresh invite.
 */
export async function prepareSuspendedIdentityInviteAction(identityId: string, form: FormData) {
  const { internalUser } = await requirePermission('users.manage');
  const reason = String(form.get('reason') ?? '').trim();
  if (reason.length < 8) throw new Error('Informe o motivo da reativação (mínimo 8 caracteres).');
  const db = createAdminClient();
  const { data: previous, error } = await db
    .from('identities')
    .select('id,email,status,auth_user_id')
    .eq('id', identityId)
    .maybeSingle();
  if (error || !previous || previous.status !== 'SUSPENDED' || previous.auth_user_id)
    throw new Error(
      'Somente identidades suspensas e sem conta Auth podem ser preparadas para novo convite.',
    );
  const existingGrants = await db
    .from('user_product_access')
    .select('id')
    .eq('identity_id', identityId)
    .in('status', ['ACTIVE', 'PENDING'])
    .limit(1);
  if (existingGrants.error || existingGrants.data?.length)
    throw new Error('Existem concessões ativas ou pendentes. Faça a revisão antes de reativar.');
  const { data: updated, error: updateError } = await db
    .from('identities')
    .update({ status: 'PENDING_INVITE' })
    .eq('id', identityId)
    .eq('status', 'SUSPENDED')
    .is('auth_user_id', null)
    .select('id');
  if (updateError || updated?.length !== 1)
    throw new Error('Não foi possível reabrir a identidade para convite.');
  const audit = await db.from('audit_logs').insert({
    actor_internal_user_id: internalUser.id,
    action: 'identity.suspension_reviewed_for_invitation',
    target_type: 'identity',
    target_id: identityId,
    source: '7service',
    reason,
    before_json: { status: 'SUSPENDED' },
    after_json: { status: 'PENDING_INVITE' },
  });
  if (audit.error)
    throw new Error(
      'Identidade reaberta; auditoria pendente. Bloqueie convites e solicite conciliação.',
    );
  revalidatePath('/usuarios');
  revalidatePath('/usuarios/' + identityId);
}

export interface GrantAccessFormState {
  error: string | null;
}
export async function grantAccessAction(
  identityId: string,
  _previous: GrantAccessFormState,
  form: FormData,
): Promise<GrantAccessFormState> {
  const { internalUser } = await requirePermission('users.access.manage');
  try {
    const subscriptionId = String(form.get('subscriptionId') ?? '');
    const roleId = String(form.get('productRoleId') ?? '');
    const db = createAdminClient();
    const { data: newAccessId, error } = await db.rpc('grant_product_access_atomic', {
      p_actor: internalUser.id,
      p_identity: identityId,
      p_subscription: subscriptionId,
      p_role: roleId,
    });
    if (error || !newAccessId)
      return {
        error: 'Não foi possível conceder acesso. Confira vínculo, licença, vigência e perfil.',
      };
    revalidatePath('/usuarios/' + identityId);
    // A new central grant does not automatically unblock an earlier remote
    // suspension. Only sync after an independently confirmed ACTIVE grant.
    const grant = await db
      .from('user_product_access')
      .select(
        'client_id,status,subscriptions!user_product_access_subscription_id_fkey(products(code))',
      )
      .eq('id', newAccessId)
      .eq('identity_id', identityId)
      .maybeSingle();
    if (grant.error || !grant.data)
      return {
        error: 'Concessão registrada, mas confirmação de sincronização indisponível.',
      };
    if (
      grant.data.status === 'ACTIVE' &&
      grant.data.subscriptions?.products?.code === 'COMMANDER7'
    ) {
      const restored = await syncCommanderRestoration({
        identityId,
        clientId: grant.data.client_id,
        productCode: 'COMMANDER7',
      });
      if (!restored.confirmed)
        return {
          error:
            'Concessão central ativa. Sincronização no Commander pendente: use "Sincronizar reativação".',
        };
    }
    return { error: null };
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Falha ao conceder acesso.' };
  }
}
async function changeStatus(
  accessId: string,
  identityId: string,
  status: 'ACTIVE' | 'SUSPENDED' | 'REVOKED',
  reason: string | null,
) {
  const { internalUser } = await requirePermission('users.access.manage');
  const db = createAdminClient();
  // Identify the target before changing the central authorization.
  const previous = await db
    .from('user_product_access')
    .select('client_id,subscription_id')
    .eq('id', accessId)
    .eq('identity_id', identityId)
    .maybeSingle();
  if (previous.error || !previous.data) throw new Error('Concessão não encontrada.');
  const subscription = await db
    .from('subscriptions')
    .select('product_id')
    .eq('id', previous.data.subscription_id)
    .single();
  if (subscription.error || !subscription.data) throw new Error('Assinatura indisponível.');
  const product = await db
    .from('products')
    .select('code')
    .eq('id', subscription.data.product_id)
    .single();
  if (product.error || !product.data) throw new Error('Produto indisponível.');

  const { error } = await db.rpc('change_product_access_status_atomic', {
    p_actor: internalUser.id,
    p_access: accessId,
    p_identity: identityId,
    p_status: status,
    p_reason: reason,
  });
  if (error) throw new Error('Não foi possível alterar o acesso e registrar a auditoria.');
  revalidatePath('/usuarios/' + identityId);

  if (status === 'ACTIVE' || product.data.code !== 'COMMANDER7') return;
  // An identity may have more than one subscription for the same product and
  // company. Do not suspend the local member while any grant remains active.
  const sameProduct = await db
    .from('subscriptions')
    .select('id')
    .eq('client_id', previous.data.client_id)
    .eq('product_id', subscription.data.product_id);
  if (sameProduct.error) throw new Error('Acesso central alterado. Reconciliação pendente.');
  const subscriptionIds = (sameProduct.data ?? []).map((item) => item.id);
  if (subscriptionIds.length) {
    const remaining = await db
      .from('user_product_access')
      .select('id')
      .eq('identity_id', identityId)
      .eq('client_id', previous.data.client_id)
      .eq('status', 'ACTIVE')
      .in('subscription_id', subscriptionIds)
      .limit(1);
    if (remaining.error) throw new Error('Acesso central alterado. Reconciliação pendente.');
    if (remaining.data?.length) return;
  }
  const sync = await syncCommanderRevocation({
    identityId,
    clientId: previous.data.client_id,
    productCode: 'COMMANDER7',
  });
  if (!sync.confirmed) {
    throw new Error('Acesso central revogado. Suspensão no Commander pendente de confirmação.');
  }
}
export async function suspendAccessAction(accessId: string, identityId: string, form: FormData) {
  return changeStatus(
    accessId,
    identityId,
    'SUSPENDED',
    String(form.get('reason') ?? '').trim() || null,
  );
}
export async function reactivateAccessAction(
  accessId: string,
  identityId: string,
  _form: FormData,
) {
  return changeStatus(accessId, identityId, 'ACTIVE', null);
}
export async function revokeAccessAction(accessId: string, identityId: string, form: FormData) {
  return changeStatus(
    accessId,
    identityId,
    'REVOKED',
    String(form.get('reason') ?? '').trim() || null,
  );
}
export async function initiateRecoveryAction(identityId: string, _form: FormData) {
  const { internalUser } = await requirePermission('recovery.initiate');
  const db = createAdminClient();
  const { data: identity, error } = await db
    .from('identities')
    .select('id,email,auth_user_id,status')
    .eq('id', identityId)
    .maybeSingle();
  if (error || !identity || !identity.auth_user_id || identity.status === 'REMOVED')
    throw new Error('Identidade nao habilitada para recuperacao.');
  const { error: resetError } = await db.auth.resetPasswordForEmail(identity.email, {
    redirectTo: 'https://portal.consultservices.com.br/redefinir-senha',
  });
  if (resetError) throw new Error('Nao foi possivel solicitar recuperacao.');
  const { error: auditError } = await db.from('audit_logs').insert({
    actor_internal_user_id: internalUser.id,
    action: 'identity.recovery_requested',
    target_type: 'identity',
    target_id: identityId,
    source: '7service',
  });
  if (auditError) throw new Error('Recuperacao solicitada, mas auditoria falhou.');
  revalidatePath('/usuarios/' + identityId);
}

/**
 * Correct a mistyped address before the account is ever activated.
 * Preserve identity ID, membership, grants and Auth UID; never touch an active user.
 */
export async function correctPendingIdentityEmailAction(
  identityId: string,
  _previous: { error: string | null; success?: string },
  form: FormData,
): Promise<{ error: string | null; success?: string }> {
  const { internalUser } = await requirePermission('users.manage');
  const requestedEmail = String(form.get('newEmail') ?? '')
    .trim()
    .toLowerCase();
  const reason = String(form.get('reason') ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requestedEmail) || requestedEmail.length > 254)
    return { error: 'Informe um e-mail válido.' };
  if (reason.length < 8) return { error: 'Informe o motivo da correção (mínimo 8 caracteres).' };

  const db = createAdminClient();
  const { data: identity, error: identityError } = await db
    .from('identities')
    .select('id,email,status,auth_user_id,activated_at')
    .eq('id', identityId)
    .maybeSingle();
  if (identityError || !identity) return { error: 'Identidade não encontrada.' };
  const previousEmail = identity.email.toLowerCase();
  if (previousEmail === requestedEmail) return { error: 'O novo e-mail deve ser diferente.' };
  if (identity.status !== 'PENDING_INVITE' || identity.activated_at || !identity.auth_user_id)
    return { error: 'Correção administrativa disponível apenas antes da ativação.' };
  const [collision, grants, invitations] = await Promise.all([
    db
      .from('identities')
      .select('id')
      .ilike('email', requestedEmail)
      .neq('id', identityId)
      .limit(1),
    db.from('user_product_access').select('id').eq('identity_id', identityId).limit(1),
    db.from('invitations').select('id').eq('identity_id', identityId).eq('status', 'SENT'),
  ]);
  if (collision.error || grants.error || invitations.error)
    return { error: 'Não foi possível validar a situação cadastral.' };
  if (collision.data?.length)
    return { error: 'O endereço informado já pertence a outra identidade.' };
  if (grants.data?.length)
    return { error: 'Há acessos associados. Solicite revisão administrativa.' };

  const { data: existingAuth, error: authError } = await db.auth.admin.getUserById(
    identity.auth_user_id,
  );
  if (authError || !existingAuth.user) return { error: 'Conta Auth não localizada.' };
  if (
    existingAuth.user.email?.toLowerCase() !== previousEmail ||
    existingAuth.user.email_confirmed_at ||
    existingAuth.user.last_sign_in_at
  )
    return { error: 'A conta Auth já foi utilizada ou diverge do cadastro. Correção bloqueada.' };

  // Never modify auth.users by SQL; the Auth Admin API enforces email uniqueness.
  const { error: updateAuthError } = await db.auth.admin.updateUserById(identity.auth_user_id, {
    email: requestedEmail,
  });
  if (updateAuthError)
    return { error: 'Não foi possível corrigir o endereço no Auth. Verifique duplicidade.' };

  const { data: updatedIdentity, error: updateIdentityError } = await db
    .from('identities')
    .update({ email: requestedEmail })
    .eq('id', identityId)
    .eq('status', 'PENDING_INVITE')
    .eq('email', identity.email)
    .select('id');
  if (updateIdentityError || updatedIdentity?.length !== 1) {
    const rollback = await db.auth.admin.updateUserById(identity.auth_user_id, {
      email: previousEmail,
    });
    return {
      error: rollback.error
        ? 'Correção parcial entre Auth e identidade. Bloqueie novos convites e solicite conciliação.'
        : 'Correção não concluída. O endereço anterior foi restaurado.',
    };
  }

  // A SENT receipt records the request, not verified inbox delivery.
  const { error: cancelError } = await db
    .from('invitations')
    .update({ status: 'CANCELLED', cancelled_at: new Date().toISOString() })
    .eq('identity_id', identityId)
    .eq('status', 'SENT');
  const { error: auditError } = await db.from('audit_logs').insert({
    actor_internal_user_id: internalUser.id,
    action: 'identity.pending_email_corrected',
    target_type: 'identity',
    target_id: identityId,
    source: '7service',
    before_json: { email: previousEmail },
    after_json: { email: requestedEmail },
    reason,
  });
  if (auditError || cancelError)
    return {
      error: 'E-mail corrigido, mas auditoria ou histórico pendente. Não reenvie até conciliar.',
    };
  revalidatePath('/usuarios');
  revalidatePath('/usuarios/' + identityId);
  return {
    error: null,
    success:
      'E-mail corrigido na identidade e no Auth. Solicite um novo convite para este endereço.',
  };
}

/**
 * An invited Auth user already exists. Supabase cannot invite the same email a
 * second time, so issue a password-setup/recovery link and activate via the
 * existing /api/auth/activate flow after the user verifies email ownership.
 */
export async function resendPendingActivationAction(identityId: string, _form: FormData) {
  const { internalUser } = await requirePermission('users.manage');
  const db = createAdminClient();
  const { data: identity, error: identityError } = await db
    .from('identities')
    .select('id,email,status,auth_user_id,activated_at')
    .eq('id', identityId)
    .maybeSingle();
  if (
    identityError ||
    !identity ||
    identity.status !== 'PENDING_INVITE' ||
    !identity.auth_user_id ||
    identity.activated_at
  )
    throw new Error('Reenvio permitido apenas para identidade com convite pendente.');

  const { data: authData, error: authError } = await db.auth.admin.getUserById(
    identity.auth_user_id,
  );
  if (
    authError ||
    !authData.user ||
    authData.user.email?.toLowerCase() !== identity.email.toLowerCase() ||
    authData.user.email_confirmed_at ||
    authData.user.last_sign_in_at
  )
    throw new Error('Conta já utilizada ou e-mail divergente. Reenvio bloqueado.');

  const { data: latest, error: latestError } = await db
    .from('invitations')
    .select('sent_at')
    .eq('identity_id', identityId)
    .eq('status', 'SENT')
    .order('sent_at', { ascending: false })
    .limit(1);
  if (latestError) throw new Error('Não foi possível consultar o histórico de convites.');
  if (latest?.[0]?.sent_at && Date.now() - new Date(latest[0].sent_at).getTime() < 60000)
    throw new Error('Aguarde pelo menos 60 segundos antes de reenviar.');

  // Customer-facing password links must never target a protected preview.
  const origin = 'https://portal.consultservices.com.br';
  const { error: sendError } = await db.auth.resetPasswordForEmail(identity.email, {
    redirectTo: new URL('/redefinir-senha', origin).toString(),
  });
  if (sendError) throw new Error('Supabase não aceitou o reenvio. Verifique o provedor de e-mail.');

  const { trackAuthInvitation } = await import('@/lib/invitations/track');
  await trackAuthInvitation({ identityId, operatorId: internalUser.id });
  const { error: auditError } = await db.from('audit_logs').insert({
    actor_internal_user_id: internalUser.id,
    action: 'identity.activation_link_resent',
    target_type: 'identity',
    target_id: identityId,
    source: '7service',
    metadata_safe: { email: identity.email, method: 'recovery_link_for_pending_invite' },
  });
  if (auditError) throw new Error('Envio solicitado, mas auditoria não confirmada.');
  revalidatePath('/usuarios/' + identityId);
}

/** Explicit retry for a centrally ACTIVE grant. Commander independently verifies it. */
export async function retryCommanderRestorationAction(
  identityId: string,
  accessId: string,
  _form: FormData,
) {
  await requirePermission('users.access.manage');
  const db = createAdminClient();
  const grant = await db
    .from('user_product_access')
    .select(
      'client_id,status,subscriptions!user_product_access_subscription_id_fkey(products(code))',
    )
    .eq('id', accessId)
    .eq('identity_id', identityId)
    .maybeSingle();
  if (
    grant.error ||
    !grant.data ||
    grant.data.status !== 'ACTIVE' ||
    grant.data.subscriptions?.products?.code !== 'COMMANDER7'
  )
    throw new Error('Somente concessão ativa do Commander pode ser sincronizada.');
  const restored = await syncCommanderRestoration({
    identityId,
    clientId: grant.data.client_id,
    productCode: 'COMMANDER7',
  });
  if (!restored.confirmed) {
    console.warn('[access-regrant] Commander sync not confirmed', { reason: restored.reason });
    throw new Error(
      'Acesso central ativo, mas sincronização não confirmada (' + restored.reason + ').',
    );
  }
  revalidatePath('/usuarios/' + identityId);
  return {
    success: 'Reativação sincronizada e confirmada no Commander. O acesso permanece ativo.',
  };
}
