"use client";

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { AutostepApiError } from "../api/client";
import { toast } from "../toast-bus";

function formatErrorMessage(error: unknown): string {
  if (error instanceof AutostepApiError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Unexpected API request failure";
}

function createAppQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError(error, query) {
        if (query.meta?.silentError === true) {
          return;
        }
        toast.error("Failed to fetch data", formatErrorMessage(error));
      }
    }),
    mutationCache: new MutationCache({
      onError(error) {
        toast.error("Action failed", formatErrorMessage(error));
      }
    }),
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        retry(failureCount, error) {
          if (
            error instanceof AutostepApiError &&
            error.statusCode >= 400 &&
            error.statusCode < 500
          ) {
            return false;
          }
          return failureCount < 1;
        }
      }
    }
  });
}

export function QueryProvider({ children }: { readonly children: ReactNode }): JSX.Element {
  const [queryClient] = useState<QueryClient>(() => createAppQueryClient());
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
