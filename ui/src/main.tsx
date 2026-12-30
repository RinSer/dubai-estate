import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AiConnect } from "@tensorpass/aiconnect";
import { AiConnectProvider } from "@tensorpass/aiconnect-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ApiError } from "./core/client";
import "@fontsource-variable/alexandria";
import "@tensorpass/aiconnect-react/styles.css";
import "./ui/theme.css";
import "./ai/aiConnectTheme.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Historical transaction data, not a live feed — refetching on every
      // window focus would burn requests to redraw identical numbers.
      refetchOnWindowFocus: false,
      staleTime: 5 * 60 * 1000,
      retry: (failureCount, error) => {
        // A 4xx is the caller's fault and fails identically on retry; only
        // network and server errors are worth a second attempt.
        if (error instanceof ApiError && error.status < 500) return false;
        return failureCount < 2;
      },
    },
  },
});

// The answers run on the visitor's own AI account. No free answers:
// questions asked that way may be used to train a provider's models.
const aiClient = new AiConnect({
  siteKey: import.meta.env.VITE_TENSORPASS_SITE_KEY,
  freeAnswers: false,
  signInCallback: "/aiconnect-callback.html",
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AiConnectProvider client={aiClient} locale="en">
        <App />
      </AiConnectProvider>
    </QueryClientProvider>
  </StrictMode>,
);
