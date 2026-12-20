import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { onSessionExpired } from "./client";
import { tokens, type Tokens } from "./tokens";

type Status = "loading" | "in" | "out";
type Session = { status: Status; signIn: (t: Tokens) => Promise<void>; signOut: () => Promise<void> };

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");
  const queryClient = useQueryClient();

  useEffect(() => {
    tokens.get().then((t) => setStatus(t ? "in" : "out"));
    onSessionExpired(() => {
      queryClient.clear();
      setStatus("out");
    });
  }, [queryClient]);

  const signIn = useCallback(async (t: Tokens) => {
    await tokens.set(t);
    setStatus("in");
  }, []);

  const signOut = useCallback(async () => {
    await tokens.clear();
    queryClient.clear();
    setStatus("out");
  }, [queryClient]);

  const value = useMemo(() => ({ status, signIn, signOut }), [status, signIn, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession fora do SessionProvider");
  return ctx;
}
