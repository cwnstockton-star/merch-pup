// Called by the fan's order confirmation page after Stripe sends them back.
// The real work lives in ../_shared/checkout.ts, shared with stripe-webhook,
// so an order is created even if this page never loads.
import { completeCheckout } from '../_shared/checkout.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }
  try {
    const { sessionId } = await req.json();
    const { status, body } = await completeCheckout(sessionId);
    return json(body, status);
  } catch (err) {
    return json({ error: (err as Error).message }, 400);
  }
});
