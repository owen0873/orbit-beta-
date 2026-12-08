import { useEffect } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { useAuth } from "./auth/AuthProvider";
import { Login } from "./auth/Login";
import { ResetPassword } from "./auth/ResetPassword";
import { clearPublicTheme } from "./marketing/theme";
import { AppShell } from "./layout/AppShell";
import { WorkspaceGate, WorkspaceRedirect } from "./workspace/WorkspaceContext";
import { RevenuePage } from "./features/revenue/RevenuePage";
import { CustomersPage } from "./features/customers/CustomersPage";
import { IntegrationsPage } from "./features/integrations/IntegrationsPage";
import { OverviewPage } from "./features/overview/OverviewPage";
import { SettingsPage } from "./features/settings/SettingsPage";
import { AcceptInvite, InviteSignIn } from "./features/settings/AcceptInvite";
import { pendingInvite } from "./features/settings/pendingInvite";
import { StorePage } from "./features/store/StorePage";
import { YouTubePage } from "./features/youtube/YouTubePage";
import { BankingPage } from "./features/banking/BankingPage";
import { DeploymentsPage } from "./features/development/DeploymentsPage";
import { BuildsPage } from "./features/development/BuildsPage";
import { ActivityPage } from "./features/development/ActivityPage";
import { DeploysRevenuePage } from "./features/development/DeploysRevenuePage";
import { DeliveryPage } from "./features/development/DeliveryPage";
import { NewsPage } from "./features/news/NewsPage";
import { PlannedPage } from "./features/planned/PlannedPage";
import { Spinner } from "./components/ui";
import { Landing } from "./marketing/Pages";

/** `/`: if someone opened an invitation link before they had to sign in, carry on to it; otherwise go to a workspace. */
function Home() {
  const token = pendingInvite();
  return token ? <Navigate to={`/invite/${token}`} replace /> : <WorkspaceRedirect />;
}

export function App() {
  const { status, recovering } = useAuth();
  useEffect(() => { if (status === "signed-in") clearPublicTheme(); }, [status]); // the app is dark whatever was chosen on the public pages
  if (status === "loading") return <div className="login"><Spinner /></div>;
  if (status === "signed-out") return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/development" element={<Navigate to="/#development" replace />} />
      <Route path="/how-it-works" element={<Navigate to="/#how" replace />} />
      <Route path="/features" element={<Navigate to="/#offers" replace />} />
      <Route path="/about" element={<Navigate to="/" replace />} />
      <Route path="/login" element={<Login initialMode="in" />} />
      <Route path="/signup" element={<Login initialMode="up" />} />
      <Route path="/invite/:token" element={<InviteSignIn />} />
      {/* a reset link that no longer works (used already, or too old) lands here without a session */}
      <Route path="/reset-password" element={<Login initialMode="forgot" notice="That reset link has expired or was already used. Enter your email and we'll send a new one." />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
  if (recovering) return <ResetPassword />; // opened from a password-reset email: choose a new password before anything else
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/invite/:token" element={<AcceptInvite />} />
      <Route path="/reset-password" element={<Navigate to="/" replace />} />
      <Route path="/development" element={<Navigate to="/" replace />} />
      <Route path="/how-it-works" element={<Navigate to="/" replace />} />
      <Route path="/about" element={<Navigate to="/" replace />} />
      <Route path="/features" element={<Navigate to="/" replace />} />
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route path="/signup" element={<Navigate to="/" replace />} />
      {/* a provider can send people back to /integrations?connected=… without a workspace id: pick one and keep the query */}
      <Route path="/integrations" element={<WorkspaceRedirect suffix="integrations" />} />
      <Route path="/:workspaceId" element={<WorkspaceGate />}>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="overview" replace />} />
          <Route path="overview" element={<OverviewPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="revenue" element={<RevenuePage />} />
          <Route path="customers" element={<CustomersPage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
          <Route path="store" element={<StorePage />} />
          <Route path="youtube" element={<YouTubePage />} />
          <Route path="banking" element={<BankingPage />} />
          <Route path="development/deployments" element={<DeploymentsPage />} />
          <Route path="development/builds" element={<BuildsPage />} />
          <Route path="development/activity" element={<ActivityPage />} />
          <Route path="development/deploys-revenue" element={<DeploysRevenuePage />} />
          <Route path="development/delivery" element={<DeliveryPage />} />
          <Route path="news" element={<NewsPage key="top" section="top" />} />
          <Route path="news/business" element={<NewsPage key="business" section="business" />} />
          <Route path="news/technology" element={<NewsPage key="technology" section="technology" />} />
          <Route path="news/developers" element={<NewsPage key="developers" section="developers" />} />
          <Route path="ads/campaigns" element={<PlannedPage plan="campaigns" />} />
          <Route path="ads/spend" element={<PlannedPage plan="spend" />} />
          <Route path="ads/audiences" element={<PlannedPage plan="audiences" />} />
          <Route path="*" element={<Navigate to="overview" replace />} />
        </Route>
      </Route>
    </Routes>
  );
}
