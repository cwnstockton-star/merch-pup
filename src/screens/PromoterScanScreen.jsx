import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import jsQR from 'jsqr';
import { supabase } from '../lib/supabase';
import { parsePickupQr, normalizePickupCode } from '../lib/pickupToken';
import {
  loadCachedOrders, saveCachedOrders, loadQueue, saveQueue, loadFlags, saveFlags, isNetworkError,
} from '../lib/pickupScanStore';
import './PromoterScanScreen.css';

// Pickup scanner for the merch table.
// Point the camera at a fan's QR → big green / orange / red answer → tap
// "Mark Picked Up". Keeps a copy of the show's orders on this phone, so when
// signal drops it keeps working: pickups are saved here and sent later, and
// any double pickup found then is flagged at the top.

const ORDER_FIELDS = 'id, qr_code, status, picked_up_at, fan:profiles!fan_id(name), order_items(name, size, quantity)';
const SCANNABLE_STATUSES = ['paid', 'picked_up', 'refunded'];
const REFRESH_EVERY_MS = 30000;

function toLocalOrder(o) {
  return {
    id: o.id,
    code: o.qr_code,
    status: o.status,
    pickedUpAt: o.picked_up_at,
    name: o.fan?.name ?? null,
    items: (o.order_items || []).map(({ name, size, quantity }) => ({ name, size, quantity })),
  };
}

function formatTime(iso) {
  if (!iso) return null;
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

// What to show for an order this phone knows about
function resultForOrder(order) {
  const base = { code: order.code, name: order.name, items: order.items };
  if (order.status === 'refunded') {
    return { ...base, tone: 'bad', title: 'Refunded', detail: "This order was refunded. Don't hand over merch." };
  }
  if (order.status === 'picked_up') {
    const at = formatTime(order.pickedUpAt);
    return {
      ...base,
      tone: 'warn',
      title: 'Already picked up',
      detail: `${at ? `Picked up at ${at}` : 'Already picked up'}${order.local ? ' (on this phone, waiting to sync)' : ''}. Don't hand over again.`,
    };
  }
  return { ...base, tone: 'ok', title: 'Ready for pickup', canConfirm: true };
}

async function decodeFrame(video, canvas, ctx, detector) {
  if (detector) {
    try {
      const codes = await detector.detect(video);
      return codes[0]?.rawValue || null;
    } catch {
      // fall back to jsQR below
    }
  }
  const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
  const w = Math.round(video.videoWidth * scale);
  const h = Math.round(video.videoHeight * scale);
  if (!w || !h) return null;
  canvas.width = w;
  canvas.height = h;
  ctx.drawImage(video, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  return jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' })?.data || null;
}

const cameraSupported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

export default function PromoterScanScreen() {
  const { eventId } = useParams();
  const navigate = useNavigate();

  const [orders, setOrders] = useState(() => loadCachedOrders(eventId)?.orders ?? {}); // keyed by pickup code
  const [syncedAt, setSyncedAt] = useState(() => loadCachedOrders(eventId)?.savedAt ?? null);
  const [queue, setQueue] = useState(() => loadQueue(eventId));
  const [flags, setFlags] = useState(() => loadFlags(eventId));
  const [eventName, setEventName] = useState('');
  const [online, setOnline] = useState(() => navigator.onLine);
  const [loadError, setLoadError] = useState(null);
  const [cameraState, setCameraState] = useState(cameraSupported ? 'starting' : 'unsupported');
  const [result, setResult] = useState(null);
  const [saving, setSaving] = useState(false);
  const [manualCode, setManualCode] = useState('');

  const videoRef = useRef(null);
  const pausedRef = useRef(false);     // camera ignores codes while a result is open
  const lastScanRef = useRef(null);    // { text, at } — stops one QR re-triggering
  const ordersRef = useRef(orders);
  const queueRef = useRef(queue);
  const syncingRef = useRef(false);

  // Keep the phone's copy up to date
  useEffect(() => { ordersRef.current = orders; saveCachedOrders(eventId, orders, syncedAt); }, [eventId, orders, syncedAt]);
  useEffect(() => { queueRef.current = queue; saveQueue(eventId, queue); }, [eventId, queue]);
  useEffect(() => { saveFlags(eventId, flags); }, [eventId, flags]);

  // Download this show's orders
  const refresh = useCallback(async () => {
    const { data, error } = await supabase
      .from('orders')
      .select(ORDER_FIELDS)
      .eq('event_id', eventId)
      .in('status', SCANNABLE_STATUSES);
    if (error) {
      if (isNetworkError(error)) setOnline(false);
      else setLoadError(error.message);
      return;
    }
    const next = {};
    for (const o of data) next[o.qr_code] = toLocalOrder(o);
    // Pickups still waiting to sync stay "picked up" on this phone
    for (const q of queueRef.current) {
      const o = next[q.code];
      if (o?.status === 'paid') next[q.code] = { ...o, status: 'picked_up', pickedUpAt: q.scannedAt, local: true };
    }
    setOrders(next);
    setSyncedAt(new Date().toISOString());
    setOnline(true);
    setLoadError(null);
  }, [eventId]);

  // Send pickups that were scanned with no signal
  const sendQueue = useCallback(async () => {
    if (syncingRef.current || queueRef.current.length === 0) return;
    syncingRef.current = true;
    const sent = new Set();
    const newFlags = [];
    try {
      for (const q of queueRef.current) {
        const { data, error } = await supabase.rpc('mark_order_picked_up', {
          p_event_id: eventId,
          p_code: q.code,
          p_scanned_at: q.scannedAt,
        });
        if (error) {
          if (isNetworkError(error)) setOnline(false);
          break; // keep it (and the rest) for the next try
        }
        sent.add(q);
        if (data.result !== 'picked_up') {
          newFlags.push({
            code: q.code,
            name: ordersRef.current[q.code]?.name ?? null,
            result: data.result,
            firstAt: data.picked_up_at,
            scannedAt: q.scannedAt,
          });
        }
      }
    } finally {
      if (sent.size) setQueue((cur) => cur.filter((q) => !sent.has(q)));
      if (newFlags.length) setFlags((cur) => [...newFlags, ...cur]);
      syncingRef.current = false;
    }
  }, [eventId]);

  const syncAll = useCallback(async () => {
    await sendQueue();
    await refresh();
  }, [sendQueue, refresh]);

  // First load, regular refreshes, and catch-up when signal returns
  useEffect(() => {
    syncAll();
    supabase.from('events').select('artist, name').eq('id', eventId).single()
      .then(({ data }) => { if (data) setEventName(data.artist || data.name); });

    const timer = setInterval(syncAll, REFRESH_EVERY_MS);
    const goOnline = () => { setOnline(true); syncAll(); };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [eventId, syncAll]);

  // ── Work out what a scanned / typed code means ──
  const handleScan = useCallback(async (text) => {
    pausedRef.current = true;
    lastScanRef.current = { text, at: Date.now() };
    navigator.vibrate?.(60);

    const parsed = await parsePickupQr(text);
    const known = ordersRef.current;
    let code = parsed.code;

    if (parsed.kind === 'unknown') {
      if (known[parsed.raw]) {
        code = parsed.raw; // order from before short codes
      } else {
        setResult({
          tone: 'bad',
          title: 'Not a pickup code',
          detail: "This isn't a Merch PUP order code. Ask the fan to open My Orders and show the QR there.",
        });
        return;
      }
    }
    if (parsed.kind === 'signed' && parsed.verified === false) {
      setResult({
        tone: 'bad',
        title: 'Code failed the security check',
        code,
        detail: "This QR has been changed or faked. Don't hand over merch.",
      });
      return;
    }
    if (parsed.kind === 'signed' && parsed.eventId !== eventId) {
      setResult({ tone: 'bad', title: 'Wrong show', code, detail: 'This order is for a different event.' });
      return;
    }

    let order = known[code];
    if (!order) {
      // Maybe ordered since this phone last synced — ask the server
      const { data, error } = await supabase
        .from('orders')
        .select(ORDER_FIELDS)
        .eq('event_id', eventId)
        .eq('qr_code', code)
        .in('status', SCANNABLE_STATUSES)
        .maybeSingle();

      if (data) {
        order = toLocalOrder(data);
        setOrders((cur) => ({ ...cur, [code]: order }));
        setOnline(true);
      } else if (error && isNetworkError(error)) {
        setOnline(false);
        if (parsed.kind === 'signed' && parsed.verified) {
          setResult({
            tone: 'ok',
            title: 'Ready — checked offline',
            code,
            items: parsed.items,
            moreItems: parsed.moreItems,
            detail: "A new order this phone hasn't downloaded yet. Its security signature checks out.",
            canConfirm: true,
          });
        } else {
          setResult({
            tone: 'warn',
            title: "Can't check this one offline",
            code,
            detail: "This order isn't saved on this phone yet and there's no signal. Check the fan's name in their Merch PUP app, or try again when signal is back.",
          });
        }
        return;
      } else if (error) {
        setResult({ tone: 'warn', title: "Couldn't check this code", code, detail: `Something went wrong looking it up: ${error.message}` });
        return;
      } else {
        setResult({ tone: 'bad', title: 'Order not found', code, detail: 'No order with this code for this show.' });
        return;
      }
    }

    setResult(resultForOrder(order));
  }, [eventId]);

  const handleScanRef = useRef(handleScan);
  useEffect(() => { handleScanRef.current = handleScan; }, [handleScan]);

  // ── Camera ──
  useEffect(() => {
    if (!cameraSupported) return;
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let stream = null;
    let raf = 0;
    let stopped = false;
    let decoding = false;
    let detector = null;

    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch {
        if (!stopped) setCameraState('blocked');
        return;
      }
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.srcObject = stream;
      try { await video.play(); } catch { /* autoplay is allowed for muted inline video */ }
      setCameraState('on');

      // Built-in QR reader where the phone has one (Android Chrome); jsQR otherwise
      try {
        if ('BarcodeDetector' in window) {
          const formats = await window.BarcodeDetector.getSupportedFormats();
          if (formats.includes('qr_code')) detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        }
      } catch { /* use jsQR */ }

      let last = 0;
      const tick = async (t) => {
        if (stopped) return;
        raf = requestAnimationFrame(tick);
        if (decoding || pausedRef.current || t - last < 120 || video.readyState < 2) return;
        last = t;
        decoding = true;
        try {
          const text = await decodeFrame(video, canvas, ctx, detector);
          const prev = lastScanRef.current;
          const repeat = prev && prev.text === text && Date.now() - prev.at < 3000;
          if (text && !repeat && !pausedRef.current && !stopped) handleScanRef.current(text);
        } finally {
          decoding = false;
        }
      };
      raf = requestAnimationFrame(tick);
    }

    start();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const closeResult = useCallback(() => {
    setResult(null);
    if (lastScanRef.current) lastScanRef.current.at = Date.now();
    pausedRef.current = false;
  }, []);

  // "Picked up" confirmations clear themselves so staff can keep scanning
  useEffect(() => {
    if (result?.tone !== 'done') return;
    const timer = setTimeout(closeResult, 1500);
    return () => clearTimeout(timer);
  }, [result, closeResult]);

  function markLocal(r, pickedUpAt, local) {
    setOrders((cur) => ({
      ...cur,
      [r.code]: {
        ...(cur[r.code] ?? { code: r.code, name: r.name ?? null, items: r.items ?? [] }),
        status: 'picked_up',
        pickedUpAt,
        local,
      },
    }));
  }

  async function confirmPickup() {
    const r = result;
    const scannedAt = new Date().toISOString();
    setSaving(true);
    const { data, error } = await supabase.rpc('mark_order_picked_up', {
      p_event_id: eventId,
      p_code: r.code,
      p_scanned_at: scannedAt,
    });
    setSaving(false);

    if (error) {
      if (isNetworkError(error)) {
        setOnline(false);
        setQueue((cur) => [...cur, { code: r.code, scannedAt }]);
        markLocal(r, scannedAt, true);
        setResult({ ...r, tone: 'done', title: 'Picked up — saved on this phone', detail: 'Will sync when signal is back.', canConfirm: false });
        return;
      }
      setResult({ ...r, tone: 'bad', title: "Couldn't save", detail: error.message, canConfirm: true });
      return;
    }

    setOnline(true);
    if (data.result === 'picked_up') {
      markLocal(r, data.picked_up_at, false);
      setResult({ ...r, tone: 'done', title: 'Picked up', detail: null, canConfirm: false });
    } else if (data.result === 'already_picked_up') {
      markLocal(r, data.picked_up_at, false);
      const at = formatTime(data.picked_up_at);
      setResult({ ...r, tone: 'warn', title: 'Already picked up', detail: `${at ? `Someone marked this picked up at ${at}` : 'Already picked up'}. Don't hand over again.`, canConfirm: false });
    } else if (data.result === 'refunded') {
      setResult({ ...r, tone: 'bad', title: 'Refunded', detail: "This order was refunded. Don't hand over merch.", canConfirm: false });
    } else {
      setResult({ ...r, tone: 'bad', title: 'Order not found', detail: 'No order with this code for this show.', canConfirm: false });
    }
  }

  function submitManual(e) {
    e.preventDefault();
    const typed = manualCode.trim();
    if (!typed) return;
    setManualCode('');
    handleScan(normalizePickupCode(typed) || typed);
  }

  const all = Object.values(orders).filter((o) => o.status !== 'refunded');
  const pickedUpCount = all.filter((o) => o.status === 'picked_up').length;

  return (
    <div className="scan screen">
      <header className="scan__header">
        <button className="scan__back" onClick={() => navigate(`/promoter/events/${eventId}`)} aria-label="Back to event">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
        <div className="scan__heading">
          <h1>Scan Pickups</h1>
          {eventName && <p>{eventName}</p>}
        </div>
        <div className="scan__count" aria-label={`${pickedUpCount} of ${all.length} orders picked up`}>
          <b>{pickedUpCount}</b>/{all.length}
        </div>
      </header>

      <div className={`scan__status ${online ? '' : 'scan__status--offline'}`} role="status">
        <span className="scan__dot" aria-hidden="true" />
        {online
          ? `Online${syncedAt ? ` · updated ${formatTime(syncedAt)}` : ''}`
          : 'No signal — keep scanning, pickups save on this phone'}
        {queue.length > 0 && <span className="scan__queue">{queue.length} to sync</span>}
      </div>

      {loadError && (
        <p className="scan__error">Couldn't load orders: {loadError}</p>
      )}

      {flags.length > 0 && (
        <section className="scan__flags" aria-label="Problems found while syncing">
          <div className="scan__flags-head">
            <b>Check {flags.length === 1 ? 'this order' : `these ${flags.length} orders`}</b>
            <button onClick={() => setFlags([])}>Clear</button>
          </div>
          <ul>
            {flags.map((f, i) => (
              <li key={`${f.code}-${i}`}>
                <span className="scan__flag-code">{f.code}</span>
                {f.name && ` · ${f.name}`}
                {' — '}
                {f.result === 'already_picked_up'
                  ? `possible double pickup: already picked up${f.firstAt ? ` at ${formatTime(f.firstAt)}` : ''}, scanned again offline at ${formatTime(f.scannedAt)}`
                  : f.result === 'refunded'
                    ? `was refunded but handed over offline at ${formatTime(f.scannedAt)}`
                    : `couldn't be matched to an order (scanned ${formatTime(f.scannedAt)})`}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="scan__camera">
        <video ref={videoRef} className="scan__video" playsInline muted aria-label="Camera view" />
        {cameraState === 'on' && <div className="scan__frame" aria-hidden="true" />}
        {cameraState === 'starting' && <p className="scan__camera-msg">Starting camera…</p>}
        {cameraState === 'blocked' && (
          <p className="scan__camera-msg">
            Camera access is off. Allow the camera for this site in your browser settings, or type codes below.
          </p>
        )}
        {cameraState === 'unsupported' && (
          <p className="scan__camera-msg">This browser can't use the camera. Type codes below instead.</p>
        )}
      </div>

      <form className="scan__manual" onSubmit={submitManual}>
        <input
          className="scan__manual-input"
          value={manualCode}
          onChange={(e) => setManualCode(e.target.value)}
          placeholder="Or type a code, e.g. 7K3QX9"
          aria-label="Pickup code"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
        />
        <button className="btn btn-primary scan__manual-btn" type="submit" disabled={!manualCode.trim()}>
          Check
        </button>
      </form>

      <p className="scan__tip">
        Open this page while you have signal and keep it open. If signal drops, keep scanning —
        pickups are saved on this phone and sent when you're back online.
      </p>

      {result && (
        <div className="scan__overlay" onClick={result.tone === 'done' ? closeResult : undefined}>
          <div
            className={`scan-sheet scan-sheet--${result.tone}`}
            role="alertdialog"
            aria-live="assertive"
            aria-label={result.title}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="scan-sheet__band">
              <span className="scan-sheet__icon" aria-hidden="true">
                {result.tone === 'ok' || result.tone === 'done' ? '✓' : result.tone === 'warn' ? '!' : '×'}
              </span>
              <h2>{result.title}</h2>
            </div>

            <div className="scan-sheet__body">
              {(result.code || result.name) && (
                <p className="scan-sheet__who">
                  {result.code && <span className="scan-sheet__code">{result.code}</span>}
                  {result.name && <span>{result.name}</span>}
                </p>
              )}

              {result.items?.length > 0 && result.tone !== 'done' && (
                <ul className="scan-sheet__items">
                  {result.items.map((it, i) => (
                    <li key={i}>
                      <span className="scan-sheet__qty">{it.quantity}×</span>
                      <span className="scan-sheet__item-name">{it.name}</span>
                      {it.size && it.size !== 'One Size' && <span className="scan-sheet__size">{it.size}</span>}
                    </li>
                  ))}
                  {result.moreItems > 0 && <li className="scan-sheet__more">+ {result.moreItems} more — check the fan's app</li>}
                </ul>
              )}

              {result.detail && <p className="scan-sheet__detail">{result.detail}</p>}

              {result.tone !== 'done' && (
                <div className="scan-sheet__actions">
                  {result.canConfirm && (
                    <button className="btn btn-accent scan-sheet__confirm" onClick={confirmPickup} disabled={saving}>
                      {saving ? 'Saving…' : 'Mark Picked Up'}
                    </button>
                  )}
                  <button className="btn btn-outline scan-sheet__next" onClick={closeResult} disabled={saving}>
                    {result.canConfirm ? 'Cancel' : 'Scan Next'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
