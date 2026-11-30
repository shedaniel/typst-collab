import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes, useParams } from "react-router-dom";
import { ErrorBoundary } from "./ErrorBoundary";
import { NotFound } from "./NotFound";
import { Toasts } from "~/ui/Toasts";
import { ConfirmHost } from "~/ui/confirm";
import { HomePage } from "~/features/home/HomePage";
import { BootScreen } from "./BootScreen";
import { UpdateBanner } from "~/features/version/UpdateBanner";
import { AccountsOnly, Gate } from "~/features/auth/Gate";
import { LoginPage } from "~/features/auth/LoginPage";
import { SetupPage } from "~/features/auth/SetupPage";
import { AccountPage } from "~/features/auth/AccountPage";
import { AdminPage } from "~/features/auth/AdminPage";
import "~/features/auth/limitNotices"; // installs the quota / rate-limit handlers
import { GuestEntryPage } from "~/features/auth/GuestEntryPage";
import { InvitePage } from "~/features/auth/InvitePage";
import { RegisterPage } from "~/features/auth/RegisterPage";

const InviteRoute = () => <InvitePage token={useParams().token ?? ""} />;

const WorkspacePage = lazy(() => import("~/features/workspace/WorkspacePage"));

export function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Suspense fallback={<BootScreen />}>
          <Routes>
            <Route path="/login" element={<AccountsOnly><LoginPage /></AccountsOnly>} />
            <Route path="/setup" element={<AccountsOnly><SetupPage /></AccountsOnly>} />
            <Route path="/register" element={<AccountsOnly><RegisterPage /></AccountsOnly>} />
            <Route path="/invite/:token" element={<AccountsOnly><InviteRoute /></AccountsOnly>} />
            <Route path="/s/:token" element={<AccountsOnly><GuestEntryPage /></AccountsOnly>} />
            <Route path="/account" element={<AccountsOnly><AccountPage /></AccountsOnly>} />
            <Route path="/admin" element={<AccountsOnly><AdminPage /></AccountsOnly>} />
            <Route path="/admin/:section" element={<AccountsOnly><AdminPage /></AccountsOnly>} />
            <Route path="/" element={<Gate><HomePage /></Gate>} />
            <Route path="/p/:projectId" element={<Gate><WorkspacePage /></Gate>} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
      <ConfirmHost />
      <UpdateBanner />
      <Toasts />
    </ErrorBoundary>
  );
}
