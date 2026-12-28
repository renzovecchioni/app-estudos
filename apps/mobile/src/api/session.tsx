import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { clearShare } from "@/features/ia/aiShare";
import { clearHandoff } from "@/features/ia/recordingHandoff";
import { clearAsk } from "@/features/ia/tutorAsk";
import { clearTutorDrafts } from "@/features/ia/tutorDrafts";
import { clearActive } from "@/lib/activeSession";
import { discardOldLessonAudio } from "@/lib/lessonAudio";
import { clearPending } from "@/lib/pendingSessions";
import { cancelReminder } from "@/lib/reminders";

import { bumpSession, onSessionExpired } from "./client";
import { clearRequests } from "./generationRequests";
import { tokens, type Tokens } from "./tokens";

type Status = "loading" | "in" | "out";
type Session = { status: Status; signIn: (t: Tokens) => Promise<void>; signOut: () => Promise<void> };

const SessionContext = createContext<Session | null>(null);

/**
 * Sessão de estudo, fila pendente, lembrete, áudio de aula e o que está só em memória (rascunhos e anexos do
 * Tutor, pedidos de geração, resposta a compartilhar, gravação preparada, pergunta à espera) são da conta que os
 * criou: nunca podem ir para outra. O cache do TanStack Query é limpo à parte, por quem chama.
 */
const forgetStudyState = () => {
  discardOldLessonAudio();
  clearAsk();
  clearTutorDrafts();
  clearRequests();
  clearShare();
  clearHandoff();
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
    bumpSession();
    await forgetStudyState();
    // De novo na entrada: um envio da conta anterior pode ter respondido depois da saída.
    queryClient.clear();
    await tokens.set(t);
    setStatus("in");
  }, [queryClient]);

  const signOut = useCallback(async () => {
    bumpSession();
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
