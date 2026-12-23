import { useRouter } from "expo-router";
import { Bookmark } from "lucide-react-native";

import { useSavedPosts } from "@/api/social";
import { PostList } from "@/features/rede/PostList";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";

export default function SalvosScreen() {
  const router = useRouter();
  const saved = useSavedPosts();
  return (
    <Screen>
      <PostList
        query={saved}
        header={
          <>
            <Button label="Voltar" variant="ghost" onPress={() => router.back()} />
            <Text variant="title" accessibilityRole="header">
              Salvos
            </Text>
          </>
        }
        empty={<EmptyState icon={Bookmark} title="Nada salvo" message="Você ainda não salvou nenhuma publicação." />}
      />
    </Screen>
  );
}
