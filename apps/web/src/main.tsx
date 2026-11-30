import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { DraftProvider } from "./app/drafts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "./api/client";
import { CONFIG } from "./api/config";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ToastProvider } from "./components/ui";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      // Retry only network trouble and server errors, never a refusal (4xx).
      retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
});

/** A build pointed at the wrong services says so plainly (FE-P0-007). */
function ConfigError({ errors }: { errors: string[] }) {
  return (
    <div className="center-screen">
      <div className="card" role="alert" style={{ width: "min(560px, 100%)" }}>
        <div className="card-body stack">
          <h1 style={{ fontSize: 20, margin: 0 }}>heyyERP is not configured</h1>
          <p style={{ margin: 0 }}>This copy of the app does not know where the ERP services are. Whoever deployed it needs to fix:</p>
          <ul style={{ margin: 0 }}>{errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      </div>
    </div>
  );
}

const router = CONFIG.errors.length ? null : createBrowserRouter([{
  path: "*",
  element: <DraftProvider><App /></DraftProvider>,
}]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {!router ? <ConfigError errors={CONFIG.errors} /> : (
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <ErrorBoundary><RouterProvider router={router} /></ErrorBoundary>
        </ToastProvider>
      </QueryClientProvider>
    )}
  </StrictMode>,
);
