import { guestSalesReleased } from '@/lib/cfiscal/guest-gate';
import { currentCustomer } from '@/lib/cfiscal/pix';
import GuestForm from './guest-form';
export default async function Cadastro() {
  const operator = guestSalesReleased() ? await currentCustomer() : null;
  if (!guestSalesReleased() || operator?.id !== process.env.CFISCAL_PILOT_IDENTITY_ID)
    return (
      <main>
        <h1>Novos cadastros temporariamente indisponíveis</h1>
      </main>
    );
  return <GuestForm />;
}
