import { BookOpen, Newspaper, Sparkles, User, Users } from "lucide-react-native";
import { Redirect, Tabs } from "expo-router";

import { useEnrollments } from "@/api/hooks";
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
  if (enrollments.isPending) return null;
  if (enrollments.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => enrollments.refetch()} />
      </Screen>
    );
  if (enrollments.data.length === 0) return <Redirect href="/onboarding" />;

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.ink,
        tabBarInactiveTintColor: colors.tabInactive,
        tabBarStyle: { backgroundColor: colors.background, borderTopColor: colors.border },
        tabBarLabelStyle: { fontFamily: tokens.font.bodyMedium, fontSize: 12 },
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
