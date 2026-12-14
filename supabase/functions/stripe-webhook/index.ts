// Stripe calls this directly the moment a checkout is paid — no fan phone
// involved. It's the safety net: if the fan's confirmation page never loads
// (phone died, tab closed, no signal), the order still gets created and the
// pickup code is waiting in My Orders.
//
// Setup: in the Stripe dashboard add a webhook endpoint pointing here for the
// "checkout.session.completed" and "checkout.session.async_payment_succeeded"
// events, then save its signing secret (whsec_…) as STRIPE_WEBHOOK_SECRET.
// Deploy with --no-verify-jwt (Stripe can't send a Supabase login token; the
// Stripe signature check below is what keeps strangers out).
import Stripe from 'npm:stripe@14.21.0';
import { completeCheckout, stripe } from '../_shared/checkout.ts';

const cryptoProvider = Stripe.createSubtleCryptoProvider();

Deno.serve(async (req) => {
  const secret = Deno.env.get('STRIPE_WEBHOOK_SECRET');
  const signature = req.headers.get('stripe-signature');
  if (!secret || !signature) return new Response('Not configured', { status: 400 });

  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      await req.text(), signature, secret, undefined, cryptoProvider,
    );
  } catch (err) {
    return new Response(`Bad signature: ${(err as Error).message}`, { status: 400 });
  }

  if (
    event.type === 'checkout.session.completed' ||
    event.type === 'checkout.session.async_payment_succeeded'
  ) {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.payment_status !== 'paid') {
      return new Response('Not paid yet', { status: 200 }); // async methods finish later
    }
    try {
      const { status, body } = await completeCheckout(session.id);
      // 409 = sold out and refunded — a finished outcome, not a failure
      console.log('checkout', session.id, status, body.error ?? 'order ok');
    } catch (err) {
      // 500 makes Stripe retry later (it keeps trying for up to 3 days)
      console.error('checkout failed', session.id, (err as Error).message);
      return new Response('Retry later', { status: 500 });
    }
  }

  return new Response('ok', { status: 200 });
});
