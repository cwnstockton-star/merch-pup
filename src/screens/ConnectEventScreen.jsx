import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Logo from '../components/Logo';
import { joinEventByCode } from '../lib/joinEvent';
import { useAuth } from '../context/AuthContext';
import './ConnectEventScreen.css';

export default function ConnectEventScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const { session } = useAuth();
  // Pre-filled when arriving from a join link that couldn't be used
  const [code, setCode] = useState(location.state?.joinCode ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(
    location.state?.joinFailed ? "We couldn't connect you with that link. Check the code and try again." : ''
  );

  async function handleCodeSubmit(e) {
    e.preventDefault();
    setError('');
    const trimmed = code.trim().toUpperCase();
    setLoading(true);

    try {
      const eventId = await joinEventByCode(session.user.id, trimmed);

      if (!eventId) {
        setError('Event code not found. Double-check the code and try again.');
        return;
      }

      navigate(`/events/${eventId}`, { state: { autoFollowed: true } });
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setLoading(false);
    }
  }



  return (
    <div className="connect screen">
      <div className="splash__grain" aria-hidden="true" />
      <div className="splash__top-bar" />

      {/* Nav */}
      <div className="create__nav">
        <button
          className="create__back"
          onClick={() => navigate(-1)}
          aria-label="Go back"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
        <Logo size="sm" />
        <div style={{ width: 36 }} />
      </div>

      {/* Content */}
      <div className="connect__content">

        <div className="connect__heading-wrap">
          <div className="connect__heading-highlight" aria-hidden="true" />
          <h1 className="connect__heading">
            Connect<br />to an event.
          </h1>
        </div>

        <p className="connect__sub">
          Your promoter or artist will provide a code or QR link.
        </p>

        <div className="connect__cards">

          {/* Card A — Enter Code */}
          <div className="connect__card">
            <div className="connect__card-icon" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="4" width="20" height="16" rx="2" />
                <path d="M8 10h8M8 14h4" />
              </svg>
            </div>
            <h2 className="connect__card-title">Enter Event Code</h2>

            <form className="connect__code-form" onSubmit={handleCodeSubmit}>
              <input
                className="input-field connect__code-input"
                type="text"
                placeholder="e.g. ABC123"
                value={code}
                onChange={(e) => { setCode(e.target.value); setError(''); }}
                aria-label="Event code"
                autoCapitalize="characters"
                spellCheck={false}
              />
              <button
                type="submit"
                className="connect__code-submit"
                aria-label="Submit code"
                disabled={!code.trim() || loading}
              >
                {loading ? (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="connect__scan-spin" aria-hidden="true">
                    <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
                  </svg>
                ) : (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="5" y1="12" x2="19" y2="12" />
                    <polyline points="12 5 19 12 12 19" />
                  </svg>
                )}
              </button>
            </form>

            {error && <p className="auth-error" style={{ marginTop: 8 }}>{error}</p>}
          </div>

          {/* Card B — scanning a venue sign. The phone's own camera app reads
              the sign's QR and opens /join/<code>, so no in-app scanner is needed. */}
          <div className="connect__card">
            <div className="connect__card-icon" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <path d="M14 14h2v2h-2zM18 14h3M14 18v3M18 18h3v3h-3z" />
              </svg>
            </div>
            <h2 className="connect__card-title">Scanning a Merch PUP sign?</h2>
            <p className="connect__card-hint">
              Just point your phone's camera app at the QR code. It opens your show
              right away, with no typing.
            </p>
          </div>

        </div>

        <button
          className="text-link connect__skip"
          onClick={() => navigate('/home')}
        >
          Skip for now - Browse Events
        </button>

      </div>

      <div className="splash__bottom-bar" style={{ marginTop: 'auto' }} />
    </div>
  );
}
