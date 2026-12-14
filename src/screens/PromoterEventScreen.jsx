import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { supabase } from '../lib/supabase';
import { eventJoinUrl } from '../lib/joinEvent';
import { isSoldOut } from '../lib/stock';
import Logo from '../components/Logo';
import './CreateAccountScreen.css';
import './PromoterEventScreen.css';

export default function PromoterEventScreen() {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  // Banner after saving merch: { tone: 'success' | 'warning', text }
  const [notice, setNotice] = useState(location.state?.notice ?? null);

  // Clear it from history so a page refresh doesn't show it again
  useEffect(() => {
    if (location.state?.notice) navigate(location.pathname, { replace: true, state: null });
  }, [location.state, location.pathname, navigate]);

  // Success banners fade away on their own; warnings stay until dismissed
  useEffect(() => {
    if (notice?.tone !== 'success') return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const [event, setEvent] = useState(null);
  const [merch, setMerch] = useState([]);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('merch'); // 'merch' | 'orders'
  const [codeCopied, setCodeCopied] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [qrPreview, setQrPreview] = useState(null);
  const [orderSearch, setOrderSearch] = useState('');
  const [smsState, setSmsState] = useState({}); // { [orderId]: 'sending' | 'sent' | 'error' }
  const newOrderIds = useRef(new Set());

  useEffect(() => {
    async function loadData() {
      const [{ data: eventData }, { data: merchData }, { data: ordersData }] = await Promise.all([
        supabase.from('events').select('*').eq('id', eventId).single(),
        supabase.from('merch_items').select('*').eq('event_id', eventId).order('created_at'),
        supabase
          .from('orders')
          .select('*, order_items(*), fan:profiles!fan_id(name, phone)')
          .eq('event_id', eventId)
          .order('created_at', { ascending: false }),
      ]);
      setEvent(eventData);
      setMerch(merchData || []);
      setOrders(ordersData || []);
      setLoading(false);
    }
    loadData();
  }, [eventId]);

  // Real-time order feed
  useEffect(() => {
    const channel = supabase
      .channel(`promoter-orders-${eventId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'orders', filter: `event_id=eq.${eventId}` },
        async (payload) => {
          const { data } = await supabase
            .from('orders')
            .select('*, order_items(*), fan:profiles!fan_id(name, phone)')
            .eq('id', payload.new.id)
            .single();
          if (data) {
            newOrderIds.current.add(data.id);
            setOrders((prev) => [data, ...prev]);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'orders', filter: `event_id=eq.${eventId}` },
        async (payload) => {
          // Refetch the whole order: when a 'pending' order becomes 'paid', its
          // items have only just been written
          const { data } = await supabase
            .from('orders')
            .select('*, order_items(*), fan:profiles!fan_id(name, phone)')
            .eq('id', payload.new.id)
            .single();
          if (!data) return;
          setOrders((prev) =>
            prev.some((o) => o.id === data.id)
              ? prev.map((o) => (o.id === data.id ? data : o))
              : [data, ...prev]
          );
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [eventId]);

  // Real-time merch inventory — picks up quantity_available changes from any source
  useEffect(() => {
    const channel = supabase
      .channel(`promoter-merch-${eventId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'merch_items', filter: `event_id=eq.${eventId}` },
        (payload) => {
          setMerch((prev) =>
            prev.map((m) => m.id === payload.new.id ? { ...m, ...payload.new } : m)
          );
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [eventId]);

  // Same check the scanner uses: records the time, and if another staff phone
  // already marked it, shows that instead of silently marking it twice
  async function markPickedUp(order) {
    const { data, error } = await supabase.rpc('mark_order_picked_up', {
      p_event_id: eventId,
      p_code: order.qr_code,
    });
    if (error) {
      alert(`Couldn't mark it picked up: ${error.message}`);
      return;
    }
    if (data.result === 'picked_up' || data.result === 'already_picked_up') {
      setOrders((prev) =>
        prev.map((o) => (o.id === order.id ? { ...o, status: 'picked_up', picked_up_at: data.picked_up_at } : o))
      );
    }
    if (data.result === 'already_picked_up') {
      alert('Heads up — this order was already marked picked up.');
    }
  }

  async function notifyFan(orderId) {
    setSmsState((prev) => ({ ...prev, [orderId]: 'sending' }));
    const { error } = await supabase.functions.invoke('notify-fan-ready', {
      body: { orderId },
    });
    setSmsState((prev) => ({ ...prev, [orderId]: error ? 'error' : 'sent' }));
    if (!error) {
      setTimeout(() => setSmsState((prev) => ({ ...prev, [orderId]: undefined })), 3000);
    }
  }

  function copyCode() {
    navigator.clipboard.writeText(event.event_code);
    setCodeCopied(true);
    setTimeout(() => setCodeCopied(false), 2000);
  }

  function copyLink() {
    navigator.clipboard.writeText(eventJoinUrl(event.event_code));
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2000);
  }

  function shareCode() {
    const url = eventJoinUrl(event.event_code);
    const text = `Join ${event.artist || event.name}'s merch pre-order on Merch PUP!\n\nEvent code: ${event.event_code}`;
    if (navigator.share) {
      navigator.share({ title: 'Merch PUP Event', text, url });
    } else {
      copyLink();
    }
  }

  // Downloads the event's join-link QR code for signs, posters, socials.
  // PNG is large enough to print; SVG scales to any size (best for sign designs).
  async function downloadQr(format) {
    const url = eventJoinUrl(event.event_code);
    const colors = { dark: '#111111', light: '#ffffff' };
    let href;
    if (format === 'svg') {
      const svg = await QRCode.toString(url, { type: 'svg', margin: 2, color: colors });
      href = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    } else {
      href = await QRCode.toDataURL(url, { width: 2048, margin: 2, color: colors });
    }
    const link = document.createElement('a');
    link.href = href;
    link.download = `merchpup-${event.event_code}-qr.${format}`;
    link.click();
    if (format === 'svg') setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  function formatDate(dateStr) {
    return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
    });
  }

  function formatTime(isoStr) {
    return new Date(isoStr).toLocaleTimeString('en-US', {
      hour: 'numeric', minute: '2-digit',
    });
  }

  // Small on-screen preview of the event's join QR code
  const eventCode = event?.event_code;
  useEffect(() => {
    if (!eventCode) return;
    let cancelled = false;
    QRCode.toDataURL(eventJoinUrl(eventCode), { width: 240, margin: 1 })
      .then((url) => { if (!cancelled) setQrPreview(url); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [eventCode]);

  // Stats derived from orders
  // 'pending' = still being finalized after payment, 'refunded' = sold out
  // mid-checkout — neither is a real order for the merch table
  const activeOrders = orders.filter((o) => o.status === 'paid' || o.status === 'picked_up');
  const totalOrders = activeOrders.length;
  const pending = activeOrders.filter((o) => o.status === 'paid').length;
  const pickedUp = activeOrders.filter((o) => o.status === 'picked_up').length;
  // What the promoter earns: the fan's total minus Merch PUP's service fee
  const merchTotal = (o) => parseFloat(o.total) - parseFloat(o.service_fee ?? 0);
  const revenue = activeOrders.reduce((sum, o) => sum + merchTotal(o), 0);

  // Order search — matches pickup code (ignoring dashes/spaces, so staff can
  // type just the last few characters), fan name, or phone digits
  const searchText = orderSearch.trim().toLowerCase();
  const searchCode = searchText.replace(/[^a-z0-9]/g, '');
  const searchDigits = searchText.replace(/\D/g, '');
  const visibleOrders = !searchText ? activeOrders : activeOrders.filter((o) => {
    const code = (o.qr_code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const name = (o.fan?.name || '').toLowerCase();
    const phone = (o.fan?.phone || '').replace(/\D/g, '');
    return (searchCode && code.includes(searchCode))
      || name.includes(searchText)
      || (searchDigits.length >= 3 && phone.includes(searchDigits));
  });

  if (loading) {
    return (
      <div className="screen" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <p style={{ color: 'var(--color-gray-400)', fontFamily: 'var(--font-heading)' }}>Loading…</p>
      </div>
    );
  }

  if (!event) {
    return (
      <div className="screen" style={{ padding: 32 }}>
        <p style={{ color: 'var(--color-gray-600)' }}>Event not found.</p>
      </div>
    );
  }

  return (
    <div className="promoter-event screen">
      <header className="promoter-event__header">
        <button
          className="create__back"
          onClick={() => navigate('/promoter/dashboard')}
          aria-label="Back to dashboard"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
        <Logo size="sm" />
        <div style={{ width: 36 }} />
      </header>

      <div className="promoter-event__content">

        {notice && (
          <div className={`promoter-event__notice promoter-event__notice--${notice.tone}`} role="status">
            {notice.tone === 'success' && (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="promoter-event__notice-icon" aria-hidden="true">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
            <p>{notice.text}</p>
            <button
              className="promoter-event__notice-close"
              onClick={() => setNotice(null)}
              aria-label="Dismiss"
            >
              ×
            </button>
          </div>
        )}

        {/* ── Title ── */}
        <div>
          <span className="badge">Event</span>
          <h1 className="promoter-event__title">{event.artist || event.name}</h1>
          <p className="promoter-event__meta">
            {event.venue_name}
            {event.city ? ` · ${event.city}` : ''}
            {event.date ? ` · ${formatDate(event.date)}` : ''}
          </p>
        </div>

        {/* ── Event code card ── */}
        <div className="promoter-event__code-card">
          <p className="promoter-event__code-label">Fan Event Code</p>
          <p className="promoter-event__code">{event.event_code}</p>
          <p className="promoter-event__code-hint">
            Share this with fans so they can connect to your event and browse merch.
          </p>
          <div className="promoter-event__code-actions">
            <button className="btn btn-outline promoter-event__copy-btn" onClick={copyCode}>
              {codeCopied ? 'Copied!' : 'Copy Code'}
            </button>
            <button className="btn btn-outline promoter-event__copy-btn" onClick={shareCode}>
              Share
            </button>
          </div>

          {/* Join link + QR — scanning it connects fans to this event, no typing */}
          <div className="promoter-event__join">
            {qrPreview && (
              <img
                src={qrPreview}
                alt={`QR code that opens the join link for event ${event.event_code}`}
                className="promoter-event__join-qr"
                width="96"
                height="96"
              />
            )}
            <div className="promoter-event__join-info">
              <p className="promoter-event__code-label">Join Link &amp; QR</p>
              <p className="promoter-event__join-url">{eventJoinUrl(event.event_code)}</p>
              <p className="promoter-event__code-hint">
                Put the QR on signs and posters. Fans scan it and land right on your event.
              </p>
            </div>
          </div>
          <div className="promoter-event__code-actions promoter-event__code-actions--wrap">
            <button className="btn btn-outline promoter-event__copy-btn" onClick={copyLink}>
              {linkCopied ? 'Copied!' : 'Copy Link'}
            </button>
            <button className="btn btn-outline promoter-event__copy-btn" onClick={() => downloadQr('png')}>
              QR (PNG)
            </button>
            <button className="btn btn-outline promoter-event__copy-btn" onClick={() => downloadQr('svg')}>
              QR (SVG)
            </button>
          </div>
        </div>

        {/* ── Tab switcher ── */}
        <div className="promoter-event__tabs" role="tablist">
          <button
            className={`promoter-event__tab ${tab === 'merch' ? 'promoter-event__tab--active' : ''}`}
            role="tab"
            aria-selected={tab === 'merch'}
            onClick={() => setTab('merch')}
          >
            Merch ({merch.length})
          </button>
          <button
            className={`promoter-event__tab ${tab === 'orders' ? 'promoter-event__tab--active' : ''}`}
            role="tab"
            aria-selected={tab === 'orders'}
            onClick={() => setTab('orders')}
          >
            Orders
            {pending > 0 && (
              <span className="promoter-event__tab-badge" aria-label={`${pending} pending`}>
                {pending}
              </span>
            )}
          </button>
        </div>

        {/* ════════════════════════════════
            MERCH TAB
        ════════════════════════════════ */}
        {tab === 'merch' && (
          <>
            <div className="promoter-event__merch-header">
              <h2 className="promoter-event__section-title">Merch</h2>
              <button
                className="btn btn-primary promoter-event__add-btn"
                onClick={() => navigate(`/promoter/events/${eventId}/merch/new`)}
              >
                + Add Item
              </button>
            </div>

            {merch.length === 0 ? (
              <div className="promoter-event__empty">
                <p>No merch items yet.</p>
                <p>Add your first item to start selling.</p>
              </div>
            ) : (
              <ul className="promoter-event__merch-list">
                {merch.map((item) => (
                  <li key={item.id} className="promoter-merch-card">
                    <button
                      className="promoter-merch-card__link"
                      onClick={() => navigate(`/promoter/events/${eventId}/merch/${item.id}/edit`)}
                      aria-label={`Edit ${item.name}`}
                    >
                      {item.image_url ? (
                        <img src={item.image_url} alt={item.name} className="promoter-merch-card__img" />
                      ) : (
                        <div className="promoter-merch-card__img promoter-merch-card__img--empty" />
                      )}
                      <div className="promoter-merch-card__info">
                        <h3 className="promoter-merch-card__name">{item.name}</h3>
                        <p className="promoter-merch-card__price">${parseFloat(item.price).toFixed(2)}</p>
                        {item.sizes?.length > 0 && (
                          <p className="promoter-merch-card__meta">
                            {/* per-size counts when tracked, e.g. "S 4 · M 0 · L 2" */}
                            {item.sizes
                              .map((size) => (size in (item.size_stock || {}) ? `${size} ${item.size_stock[size]}` : size))
                              .join(' · ')}
                          </p>
                        )}
                        <p className={`promoter-merch-card__meta promoter-merch-card__qty ${isSoldOut(item) ? 'promoter-merch-card__qty--soldout' : ''}`}>
                          {isSoldOut(item) ? 'Sold out' : `In stock: ${item.quantity_available}`}
                        </p>
                      </div>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="promoter-merch-card__arrow" aria-hidden="true">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                      </svg>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {/* ════════════════════════════════
            ORDERS TAB
        ════════════════════════════════ */}
        {tab === 'orders' && (
          <>
            <button
              className="btn btn-primary promoter-orders__scan-btn"
              onClick={() => navigate(`/promoter/events/${eventId}/scan`)}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
                <path d="M7 12h10" />
              </svg>
              Scan Pickups
            </button>

            {/* Stats row */}
            <div className="promoter-orders__stats">
              <div className="promoter-orders__stat">
                <span className="promoter-orders__stat-val">{totalOrders}</span>
                <span className="promoter-orders__stat-label">Orders</span>
              </div>
              <div className="promoter-orders__stat-divider" />
              <div className="promoter-orders__stat">
                <span className="promoter-orders__stat-val promoter-orders__stat-val--pending">{pending}</span>
                <span className="promoter-orders__stat-label">Pending</span>
              </div>
              <div className="promoter-orders__stat-divider" />
              <div className="promoter-orders__stat">
                <span className="promoter-orders__stat-val promoter-orders__stat-val--done">{pickedUp}</span>
                <span className="promoter-orders__stat-label">Picked Up</span>
              </div>
              <div className="promoter-orders__stat-divider" />
              <div className="promoter-orders__stat">
                <span className="promoter-orders__stat-val">${revenue.toFixed(2)}</span>
                <span className="promoter-orders__stat-label">Revenue</span>
              </div>
            </div>

            {activeOrders.length === 0 ? (
              <div className="promoter-event__empty">
                <p>No orders yet.</p>
                <p>New orders will appear here in real time.</p>
              </div>
            ) : (
              <>
              <div className="promoter-orders__search">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
                </svg>
                <input
                  type="search"
                  className="promoter-orders__search-input"
                  placeholder="Search code, name, or phone"
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  aria-label="Search orders"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                />
              </div>
              {searchText && (
                <p className="promoter-orders__search-count">
                  {visibleOrders.length === 0
                    ? 'No orders match.'
                    : `Showing ${visibleOrders.length} of ${activeOrders.length} orders`}
                </p>
              )}
              <ul className="promoter-orders__list">
                {visibleOrders.map((order) => {
                  const isNew = newOrderIds.current.has(order.id);
                  const isPaid = order.status === 'paid';
                  return (
                    <li
                      key={order.id}
                      className={`promoter-order-card ${isNew ? 'promoter-order-card--new' : ''} ${!isPaid ? 'promoter-order-card--done' : ''}`}
                    >
                      <div className="promoter-order-card__top">
                        <div>
                          <p className="promoter-order-card__code">{order.qr_code}</p>
                          <p className="promoter-order-card__time">{formatTime(order.created_at)}</p>
                          {order.fan?.name && (
                            <p className="promoter-order-card__fan">{order.fan.name}</p>
                          )}
                          {order.fan?.phone && (
                            <a
                              className="promoter-order-card__phone"
                              href={`tel:${order.fan.phone}`}
                            >
                              {order.fan.phone}
                            </a>
                          )}
                        </div>
                        <span className={`promoter-order-card__status ${isPaid ? 'promoter-order-card__status--paid' : 'promoter-order-card__status--done'}`}>
                          {isPaid ? 'Ready' : 'Picked Up'}
                        </span>
                      </div>

                      {/* Items */}
                      <ul className="promoter-order-card__items">
                        {order.order_items?.map((item) => (
                          <li key={item.id} className="promoter-order-card__item">
                            <span className="promoter-order-card__item-name">{item.name}</span>
                            {item.size && item.size !== 'One Size' && (
                              <span className="promoter-order-card__item-size">{item.size}</span>
                            )}
                            <span className="promoter-order-card__item-qty">×{item.quantity}</span>
                          </li>
                        ))}
                      </ul>

                      <div className="promoter-order-card__footer">
                        <span className="promoter-order-card__total">${merchTotal(order).toFixed(2)}</span>
                        {isPaid && (
                          <div className="promoter-order-card__actions">
                            {order.fan?.phone && (
                              <button
                                className={`btn promoter-order-card__sms-btn ${smsState[order.id] === 'sent' ? 'promoter-order-card__sms-btn--sent' : smsState[order.id] === 'error' ? 'promoter-order-card__sms-btn--error' : ''}`}
                                onClick={() => notifyFan(order.id)}
                                disabled={!!smsState[order.id]}
                              >
                                {smsState[order.id] === 'sending' ? 'Sending…'
                                  : smsState[order.id] === 'sent' ? 'Sent!'
                                  : smsState[order.id] === 'error' ? 'Failed'
                                  : 'Text Fan'}
                              </button>
                            )}
                            <button
                              className="btn btn-accent promoter-order-card__pickup-btn"
                              onClick={() => markPickedUp(order)}
                            >
                              Mark Picked Up
                            </button>
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              </>
            )}
          </>
        )}

      </div>
    </div>
  );
}
