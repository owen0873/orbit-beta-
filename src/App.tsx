import { Navigate, Route, Routes } from "react-router-dom";
import { useAuth } from "./auth/AuthProvider";
import { Login } from "./auth/Login";
import { AppShell } from "./layout/AppShell";
import { WorkspaceGate, WorkspaceRedirect } from "./workspace/WorkspaceContext";
import { RevenuePage } from "./features/revenue/RevenuePage";
import { CustomersPage } from "./features/customers/CustomersPage";
import { IntegrationsPage } from "./features/integrations/IntegrationsPage";
import { Spinner } from "./components/ui";

export function App() {
  const { status } = useAuth();
  if (status === "loading") return <div className="login"><Spinner /></div>;
  if (status === "signed-out") return <Login />;
  return (
    <Routes>
      <Route path="/" element={<WorkspaceRedirect />} />
      {/* Stripe sends people back to /integrations?stripe=connected without a workspace id */}
      <Route path="/integrations" element={<WorkspaceRedirect suffix="integrations" />} />
      <Route path="/:workspaceId" element={<WorkspaceGate />}>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="revenue" replace />} />
          <Route path="revenue" element={<RevenuePage />} />
          <Route path="customers" element={<CustomersPage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
          <Route path="*" element={<Navigate to="revenue" replace />} />
        </Route>
      </Route>
    </Routes>
  );
}
