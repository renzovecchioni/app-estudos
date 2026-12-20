import { BookOpen, CalendarCheck, NotebookPen, User } from "lucide-react-native";
import { Redirect, Tabs } from "expo-router";

import { useEnrollments } from "@/api/hooks";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { tokens } from "@/ui/tokens";

export default function TabsLayout() {
  const enrollments = useEnrollments();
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
        tabBarActiveTintColor: tokens.colors.ink,
        tabBarInactiveTintColor: "#8A8A84",
        tabBarLabelStyle: { fontFamily: tokens.font.bodyMedium, fontSize: 12 },
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Hoje", tabBarIcon: ({ color }) => <CalendarCheck color={color} size={24} /> }} />
      <Tabs.Screen name="praticar" options={{ title: "Praticar", tabBarIcon: ({ color }) => <BookOpen color={color} size={24} /> }} />
      <Tabs.Screen name="erros" options={{ title: "Erros", tabBarIcon: ({ color }) => <NotebookPen color={color} size={24} /> }} />
      <Tabs.Screen name="voce" options={{ title: "Você", tabBarIcon: ({ color }) => <User color={color} size={24} /> }} />
    </Tabs>
  );
}
