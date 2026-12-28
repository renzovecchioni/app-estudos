import { BookOpen, Newspaper, Sparkles, User, Users } from "lucide-react-native";
import { Redirect, Tabs } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";

import { useEnrollments } from "@/api/hooks";
import { useFlushPendingSessions } from "@/api/learn";
import { useReminderSync } from "@/api/productivity";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

// Ordem fixa: Rede · Comunidades · Aprender · IA · Você.
const TABS = [
  { name: "rede", title: "Rede", Icon: Newspaper },
  { name: "comunidades", title: "Comunidades", Icon: Users },
  { name: "aprender", title: "Aprender", Icon: BookOpen },
  { name: "ia", title: "IA", Icon: Sparkles },
  { name: "voce", title: "Você", Icon: User },
] as const;

export default function TabsLayout() {
  const { colors } = useTheme();
  const enrollments = useEnrollments();
  useReminderSync();
  const flushPendingSessions = useFlushPendingSessions();
  // Sessões guardadas sem rede seguem para o servidor ao abrir o app e ao voltar a ele.
  useEffect(() => {
    void flushPendingSessions();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void flushPendingSessions();
    });
    return () => sub.remove();
  }, [flushPendingSessions]);
  if (enrollments.isPending) return null;
  // Só sem nenhum dado: uma releitura que falha não pode desmontar as abas (e a gravação em curso).
  if (enrollments.isLoadingError)
    return (
      <Screen>
        <ErrorState onRetry={() => enrollments.refetch()} />
      </Screen>
    );
  if (enrollments.data.length === 0) return <Redirect href="/onboarding" />;

  return (
    <Tabs
      // Voltar desfaz só as abas visitadas. O padrão põe a Rede embaixo de qualquer aba: quem abre o Tutor pela
      // `sessao` (fora das abas) cairia na Rede em vez de retornar à sessão.
      backBehavior="history"
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.ink,
        tabBarInactiveTintColor: colors.tabInactive,
        tabBarStyle: { backgroundColor: colors.background, borderTopColor: colors.border },
        // A barra tem 49 de altura e o botão 5 de margem interna: ícone e rótulo precisam caber em 38, senão o
        // rótulo é cortado embaixo. O corpo 11 e a largura além de 100% (avança na margem do botão) fazem
        // "Comunidades" caber inteiro numa tela de 360 ou mais de largura.
        tabBarIconStyle: { height: 24 },
        tabBarLabelStyle: { fontFamily: tokens.font.bodyMedium, fontSize: 11, lineHeight: 14, maxWidth: "120%" },
      }}
    >
      {TABS.map(({ name, title, Icon }) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{ title, tabBarIcon: ({ color }) => <Icon color={color} size={24} /> }}
        />
      ))}
    </Tabs>
  );
}
