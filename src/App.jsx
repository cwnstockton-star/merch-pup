import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { CartProvider } from './context/CartContext';
import SplashScreen from './screens/SplashScreen';
import OnboardingScreen from './screens/OnboardingScreen';
import CreateAccountScreen from './screens/CreateAccountScreen';
import LoginScreen from './screens/LoginScreen';
import ConnectEventScreen from './screens/ConnectEventScreen';
import JoinEventScreen from './screens/JoinEventScreen';
import HomeFeedScreen from './screens/HomeFeedScreen';
import EventsListScreen from './screens/EventsListScreen';
import EventDetailScreen from './screens/EventDetailScreen';
import ProductDetailScreen from './screens/ProductDetailScreen';
import CartScreen from './screens/CartScreen';
import OrderConfirmationScreen from './screens/OrderConfirmationScreen';
import ProfileScreen from './screens/ProfileScreen';
import MyEventsScreen from './screens/MyEventsScreen';
import OrderHistoryScreen from './screens/OrderHistoryScreen';
import PromoterDashboardScreen from './screens/PromoterDashboardScreen';
import PromoterSignupScreen from './screens/PromoterSignupScreen';
import PromoterCreateEventScreen from './screens/PromoterCreateEventScreen';
import PromoterEventScreen from './screens/PromoterEventScreen';
import PromoterAddMerchScreen from './screens/PromoterAddMerchScreen';
import PromoterSettingsScreen from './screens/PromoterSettingsScreen';
// Only promoters need the camera scanner, so it loads on first visit instead of for everyone
const PromoterScanScreen = lazy(() => import('./screens/PromoterScanScreen'));

// Redirects unauthenticated users to /login.
// If requiredRole is set, also checks that the user's role matches.
function ProtectedRoute({ requiredRole, children }) {
  const { session, profile, loading, initError, profileError } = useAuth();

  if (loading) {
    return (
      <div className="screen" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <p style={{ color: 'var(--color-gray-400)', fontFamily: 'var(--font-heading)' }}>Loading…</p>
      </div>
    );
  }

  if (initError && !session) {
    return (
      <div className="screen" style={{ alignItems: 'center', justifyContent: 'center', gap: 16 }}>
        <p style={{ color: 'var(--color-gray-400)', fontFamily: 'var(--font-heading)', textAlign: 'center', padding: '0 24px' }}>
          Taking longer than expected to sign you in.
        </p>
        <button className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }

  if (!session) {
    console.warn('[ProtectedRoute] no session — redirecting to /login');
    return <Navigate to="/login" replace />;
  }

  // A failed/slow profile fetch leaves profile null, which looks identical to
  // "wrong role" below — don't let that silently redirect someone away from
  // the page they were trying to reach (e.g. mid order-confirmation).
  if (requiredRole && profileError && profile?.role !== requiredRole) {
    console.warn('[ProtectedRoute] profileError, showing retry prompt', { requiredRole, profile });
    return (
      <div className="screen" style={{ alignItems: 'center', justifyContent: 'center', gap: 16 }}>
        <p style={{ color: 'var(--color-gray-400)', fontFamily: 'var(--font-heading)', textAlign: 'center', padding: '0 24px' }}>
          Couldn't verify your account. Check your connection and try again.
        </p>
        <button className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }

  if (requiredRole && profile?.role !== requiredRole) {
    console.warn('[ProtectedRoute] role mismatch — redirecting', { requiredRole, profile, profileError });
    // Send promoter users to their dashboard, fans to the home feed
    return <Navigate to={profile?.role === 'promoter' ? '/promoter/dashboard' : '/home'} replace />;
  }

  return children;
}

function AppRoutes() {
  return (
    <Routes>
      {/* Public */}
      <Route path="/" element={<SplashScreen />} />
      <Route path="/onboarding" element={<OnboardingScreen />} />
      <Route path="/create-account" element={<CreateAccountScreen />} />
      <Route path="/login" element={<LoginScreen />} />
      {/* Event join links from QR signs / shared links — works signed in or out */}
      <Route path="/join/:code" element={<JoinEventScreen />} />

      {/* Fan-only */}
      <Route path="/connect-event" element={<ProtectedRoute requiredRole="fan"><ConnectEventScreen /></ProtectedRoute>} />
      <Route path="/home" element={<ProtectedRoute requiredRole="fan"><HomeFeedScreen /></ProtectedRoute>} />
      <Route path="/events" element={<ProtectedRoute requiredRole="fan"><EventsListScreen /></ProtectedRoute>} />
      <Route path="/events/:eventId" element={<ProtectedRoute requiredRole="fan"><EventDetailScreen /></ProtectedRoute>} />
      <Route path="/events/:eventId/merch/:merchId" element={<ProtectedRoute requiredRole="fan"><ProductDetailScreen /></ProtectedRoute>} />
      <Route path="/cart" element={<ProtectedRoute requiredRole="fan"><CartScreen /></ProtectedRoute>} />
      {/* Signed-in only, no role check: a slow account lookup must never bounce a fan off the page that confirms their payment */}
      <Route path="/order-confirmation" element={<ProtectedRoute><OrderConfirmationScreen /></ProtectedRoute>} />
      <Route path="/my-events" element={<ProtectedRoute requiredRole="fan"><MyEventsScreen /></ProtectedRoute>} />
      <Route path="/profile" element={<ProtectedRoute requiredRole="fan"><ProfileScreen /></ProtectedRoute>} />
      <Route path="/order-history" element={<ProtectedRoute requiredRole="fan"><OrderHistoryScreen /></ProtectedRoute>} />

      {/* Promoter signup — public */}
      <Route path="/promoter/signup" element={<PromoterSignupScreen />} />

      {/* Promoter-only */}
      <Route path="/promoter/dashboard" element={<ProtectedRoute requiredRole="promoter"><PromoterDashboardScreen /></ProtectedRoute>} />
      <Route path="/promoter/events/new" element={<ProtectedRoute requiredRole="promoter"><PromoterCreateEventScreen /></ProtectedRoute>} />
      <Route path="/promoter/events/:eventId" element={<ProtectedRoute requiredRole="promoter"><PromoterEventScreen /></ProtectedRoute>} />
      <Route path="/promoter/events/:eventId/scan" element={<ProtectedRoute requiredRole="promoter"><Suspense fallback={null}><PromoterScanScreen /></Suspense></ProtectedRoute>} />
      <Route path="/promoter/events/:eventId/merch/new" element={<ProtectedRoute requiredRole="promoter"><PromoterAddMerchScreen /></ProtectedRoute>} />
      <Route path="/promoter/events/:eventId/merch/:merchId/edit" element={<ProtectedRoute requiredRole="promoter"><PromoterAddMerchScreen /></ProtectedRoute>} />
      <Route path="/promoter/settings" element={<ProtectedRoute requiredRole="promoter"><PromoterSettingsScreen /></ProtectedRoute>} />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <CartProvider>
          <div className="app-shell">
            <AppRoutes />
          </div>
        </CartProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
