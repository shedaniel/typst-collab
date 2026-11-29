import { lazy, Suspense } from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { ErrorBoundary } from "./ErrorBoundary";
import { NotFound } from "./NotFound";
import { Toasts } from "~/ui/Toasts";
import { ConfirmHost } from "~/ui/confirm";
import { HomePage } from "~/features/home/HomePage";
import { BootScreen } from "./BootScreen";
import { UpdateBanner } from "~/features/version/UpdateBanner";

const WorkspacePage = lazy(() => import("~/features/workspace/WorkspacePage"));

export function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Suspense fallback={<BootScreen />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/p/:projectId" element={<WorkspacePage />} />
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
