import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./auth";
import { Header } from "./components";

const KEY = "noma-guest";
// Storage can be blocked by the browser, so the choice is also kept in memory.
let chosen = false;

export function isGuest() {
  try {
    return chosen || localStorage.getItem(KEY) === "1";
  } catch {
    return chosen;
  }
}

export function continueAsGuest() {
  chosen = true;
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // The choice still holds until the page is closed.
  }
}

/// Search pages are for members and for people who chose to look around as a
/// guest. Anybody else starts on the landing page, which remembers where they
/// were going. Single listings stay open so that a shared link works.
export function Browsable({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const { pathname, search } = useLocation();
  if (user || isGuest()) return <>{children}</>;
  if (loading)
    return (
      <>
        <Header />
        <main id="main" className="section">
          Loading…
        </main>
      </>
    );
  return <Navigate to="/" replace state={{ from: pathname + search }} />;
}
