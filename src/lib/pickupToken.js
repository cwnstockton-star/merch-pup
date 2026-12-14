// Reads what's inside a fan's pickup QR code.
//
// Newer orders carry a signed QR: "MP1.<order details>.<signature>". The
// signature is made on the server with a private key; the public key below
// can only CHECK signatures, not make them — so it's safe to ship in the app.
// That lets the promoter's scanner confirm an order is real with no signal.
//
// Older orders (and typed codes) are just the short code, e.g. "MP-7K3QX9".

// Must match the PICKUP_SIGNING_KEY secret used by verify-checkout-session
const PICKUP_PUBLIC_KEY = 'L5oK3OR21OYIT3eD5bECs63hNCq32UfayKga5m5Bpsg';
const PREFIX = 'MP1.';

function base64UrlToBytes(s) {
  let b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

let keyPromise = null;
function getPublicKey() {
  // null if this browser can't check signatures (very old phones)
  keyPromise ??= crypto.subtle
    .importKey('raw', base64UrlToBytes(PICKUP_PUBLIC_KEY), { name: 'Ed25519' }, false, ['verify'])
    .catch(() => null);
  return keyPromise;
}

// "mp 7k3qx9", "7K3QX9", "MP-7K3QX9" → "MP-7K3QX9". Anything else → null.
export function normalizePickupCode(input) {
  const clean = (input || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^MP(?=[A-Z0-9]{6}$)/, '');
  return /^[A-HJ-NP-Z2-9]{6}$/.test(clean) ? `MP-${clean}` : null;
}

// Returns one of:
//   { kind: 'signed', code, eventId, items, moreItems, verified }
//       verified: true = genuine, false = forged/edited, null = this phone can't check
//   { kind: 'code', code }
//   { kind: 'unknown', raw }
export async function parsePickupQr(text) {
  const raw = (text || '').trim();

  if (raw.startsWith(PREFIX)) {
    const [, body, sig] = raw.split('.');
    let data = null;
    try {
      data = JSON.parse(new TextDecoder().decode(base64UrlToBytes(body)));
    } catch {
      return { kind: 'unknown', raw };
    }
    if (!data?.c || !sig) return { kind: 'unknown', raw };

    let verified = null;
    const key = await getPublicKey();
    if (key) {
      try {
        verified = await crypto.subtle.verify(
          { name: 'Ed25519' },
          key,
          base64UrlToBytes(sig),
          new TextEncoder().encode(PREFIX + body),
        );
      } catch {
        verified = false;
      }
    }

    return {
      kind: 'signed',
      code: data.c,
      eventId: data.e,
      items: (data.i || []).map(([quantity, name, size]) => ({ quantity, name, size })),
      moreItems: data.m || 0,
      verified,
    };
  }

  const code = normalizePickupCode(raw);
  return code ? { kind: 'code', code } : { kind: 'unknown', raw };
}
