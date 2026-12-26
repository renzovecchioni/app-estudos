import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { clearAsk } from "@/features/ia/tutorAsk";
import { clearActive } from "@/lib/activeSession";
import { discardOldLessonAudio } from "@/lib/lessonAudio";
import { clearPending } from "@/lib/pendingSessions";
import { cancelReminder } from "@/lib/reminders";

import { onSessionExpired } from "./client";
import { tokens, type Tokens } from "./tokens";

type Status = "loading" | "in" | "out";
type Session = { status: Status; signIn: (t: Tokens) => Promise<void>; signOut: () => Promise<void> };

const SessionContext = createContext<Session | null>(null);

/** Sessão de estudo, fila pendente, lembrete, áudio de aula e a pergunta à espera do Tutor são da conta que os criou: nunca podem ir para outra. */
const forgetStudyState = () => {
  discardOldLessonAudio();
  clearAsk();
  return Promise.all([clearActive(), clearPending(), cancelReminder().catch(() => {})]);
};

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");
  const queryClient = useQueryClient();

  useEffect(() => {
    tokens.get().then((t) => setStatus(t ? "in" : "out"));
    onSessionExpired(() => {
      void forgetStudyState();
      queryClient.clear();
      setStatus("out");
    });
  }, [queryClient]);

  const signIn = useCallback(async (t: Tokens) => {
    await forgetStudyState();
    await tokens.set(t);
    setStatus("in");
  }, []);

  const signOut = useCallback(async () => {
    // Primeiro a fila, depois as credenciais: nenhum envio em curso segue sem dono.
    await forgetStudyState();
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
