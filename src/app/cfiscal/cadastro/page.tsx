import { guestSalesReleased } from '@/lib/cfiscal/guest-gate';
import GuestForm from './guest-form';
export default function Cadastro() {
  if (!guestSalesReleased())
    return (
      <main>
        <h1>Novos cadastros temporariamente indisponíveis</h1>
      </main>
    );
  return <GuestForm />;
}
