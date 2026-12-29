import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { api, type User } from "./api";
import { Auth, Protected } from "./auth";
import { Header, Footer } from "./components";
import { Browsable } from "./guest";
import { AgentProfile } from "./pages/AgentProfile";
import { Account } from "./pages/Account";
import { Console, AcceptInvitation } from "./console/Console";
import { Help } from "./pages/Help";
import { Home } from "./pages/Home";
import { Browse } from "./pages/Browse";
import { Authentication } from "./pages/Authentication";
import { Detail } from "./pages/Detail";
import { Dashboard } from "./pages/Dashboard";
import { ListingForm } from "./pages/ListingForm";
import { Saved } from "./pages/Saved";
import { SavedSearches, UnsubscribeSavedSearch } from "./pages/SavedSearches";
import { Discover } from "./pages/Discover";
import { PublicAgentProfile } from "./pages/PublicAgentProfile";
import { Notifications } from "./pages/Notifications";
import { Billing } from "./pages/Billing";
import { PropertyVerification } from "./pages/PropertyVerification";
import {
  ForgotPassword,
  ResetPassword,
  VerifyEmail,
} from "./pages/PasswordRecovery";

function BillingReturn() {
  return <Navigate to={`/billing${useLocation().search}`} replace />;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      setUser(await api<User>("/auth/me"));
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return (
    <Auth.Provider value={{ user, loading, refresh }}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route
          path="/properties"
          element={
            <Browsable>
              <Browse />
            </Browsable>
          }
        />
        <Route path="/properties/:slug" element={<Detail />} />
        <Route path="/agents/:id" element={<PublicAgentProfile />} />
        <Route path="/login" element={<Authentication key="login" />} />
        <Route path="/join" element={<Authentication key="join" />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route
          path="/discover"
          element={
            <Browsable>
              <Discover />
            </Browsable>
          }
        />
        <Route
          path="/saved-searches"
          element={
            <>
              <Header />
              <Protected>
                <main id="main" className="section">
                  <SavedSearches />
                </main>
              </Protected>
              <Footer />
            </>
          }
        />
        {/* Not protected: an unsubscribe link from an email has to work
            without signing in, or it is not an unsubscribe link. */}
        <Route
          path="/saved-searches/unsubscribe"
          element={
            <>
              <Header />
              <main id="main" className="section">
                <UnsubscribeSavedSearch />
              </main>
              <Footer />
            </>
          }
        />
        <Route
          path="/notifications"
          element={
            <>
              <Header />
              <Protected>
                <main id="main" className="section">
                  <Notifications />
                </main>
              </Protected>
              <Footer />
            </>
          }
        />
        {/* Where the payment provider sends people back to. The query string
            carries the reference the billing page confirms. */}
        <Route path="/billing/return" element={<BillingReturn />} />
        <Route
          path="/billing"
          element={
            <>
              <Header />
              <Protected>
                <main id="main" className="section">
                  <Billing />
                </main>
              </Protected>
              <Footer />
            </>
          }
        />
        <Route
          path="/account"
          element={
            <>
              <Header />
              <Protected>
                <main id="main" className="section">
                  <Account />
                </main>
              </Protected>
              <Footer />
            </>
          }
        />
        <Route
          path="/saved"
          element={
            <>
              <Header />
              <Protected>
                <main id="main" className="section">
                  <Saved />
                </main>
              </Protected>
              <Footer />
            </>
          }
        />
        <Route
          path="/dashboard"
          element={
            <>
              <Header />
              <Protected>
                <main id="main" className="section">
                  <Dashboard />
                </main>
              </Protected>
              <Footer />
            </>
          }
        />
        <Route
          path="/dashboard/profile"
          element={
            <>
              <Header />
              <Protected agent>
                <main id="main" className="section">
                  <AgentProfile />
                </main>
              </Protected>
              <Footer />
            </>
          }
        />
        {/* The console has its own shell: it is not part of the public site,
            is absent from every public menu and the sitemap, and is served
            noindex. The server checks administrator membership on every one of
            its requests, so the address itself grants nothing. */}
        <Route path="/console/accept" element={<AcceptInvitation />} />
        <Route path="/console/*" element={<Console />} />
        <Route path="/help/*" element={<Help />} />
        <Route
          path="/dashboard/properties/:id/verification"
          element={
            <>
              <Header />
              <Protected>
                <main id="main" className="section">
                  <PropertyVerification />
                </main>
              </Protected>
              <Footer />
            </>
          }
        />
        <Route
          path="/dashboard/new"
          element={
            <>
              <Header />
              <Protected>
                <main id="main" className="section">
                  <ListingForm />
                </main>
              </Protected>
              <Footer />
            </>
          }
        />
        <Route
          path="/dashboard/edit/:slug"
          element={
            <>
              <Header />
              <Protected>
                <main id="main" className="section">
                  <ListingForm />
                </main>
              </Protected>
              <Footer />
            </>
          }
        />
        <Route
          path="*"
          element={
            <>
              <Header />
              <main id="main" className="section empty">
                <h1>This door leads somewhere else.</h1>
                <Link to="/" className="button olive">
                  Back home <ArrowRight size={16} />
                </Link>
              </main>
            </>
          }
        />
      </Routes>
    </Auth.Provider>
  );
}
