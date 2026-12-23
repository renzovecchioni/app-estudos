import { useRouter } from "expo-router";
import { Newspaper, Search } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useMe } from "@/api/productivity";
import { useFeed, useFollowRequests } from "@/api/social";
import type { FeedTab } from "@/api/types";
import { PostList } from "@/features/rede/PostList";
import { PRIVATE_PROFILE_TEXT, PrivateProfileNotice } from "@/features/rede/PrivateProfileNotice";
import { RestrictedBanner, restrictionText } from "@/features/rede/RestrictedBanner";
import { newPostHref, requestsHref, searchHref } from "@/features/rede/routes";
import { canParticipate, canPublish } from "@/lib/participation";
import { Button } from "@/ui/Button";
import { EmptyState } from "@/ui/EmptyState";
import { FAB } from "@/ui/FAB";
import { Screen } from "@/ui/Screen";
import { SegmentedControl } from "@/ui/SegmentedControl";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** Cobre o botão flutuante (56 + 24 de margem) mais uma folga, para ele não tapar o último cartão. */
const FAB_CLEARANCE = 104;

const TABS: { value: FeedTab; label: string }[] = [
  { value: "for_you", label: "Para você" },
  { value: "following", label: "Seguindo" },
];

export default function RedeScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const [tab, setTab] = useState<FeedTab>("for_you");
  const feed = useFeed(tab);
  const me = useMe();
  const requests = useFollowRequests();

  const publish = !!me.data && canPublish(me.data);
  const pending = requests.data?.length ?? 0;

  const header = (
    <>
      <View style={styles.titleRow}>
        <Text variant="title" accessibilityRole="header">
          Rede
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Buscar"
          onPress={() => router.push(searchHref())}
          style={[styles.iconButton, { backgroundColor: colors.ink }]}
        >
          <Search size={22} color={colors.inverse} />
        </Pressable>
      </View>
      <View style={styles.shortcuts}>
        <View style={styles.shortcut}>
          <Button label="Salvos" variant="ghost" onPress={() => router.push("/rede/salvos")} />
        </View>
        {pending > 0 ? (
          <View style={styles.shortcut}>
            <Button label={`Pedidos (${pending})`} variant="ghost" onPress={() => router.push(requestsHref())} />
          </View>
        ) : null}
      </View>
      <RestrictedBanner />
      <PrivateProfileNotice />
      <SegmentedControl options={TABS} value={tab} onChange={setTab} />
    </>
  );

  return (
    <Screen>
      <PostList
        testID="rede-lista"
        query={feed}
        header={header}
        empty={
          tab === "for_you" ? (
            <EmptyState
              icon={Newspaper}
              title="Ainda não há publicações"
              message={emptyForYouMessage(me.data)}
            />
          ) : (
            <View style={styles.emptyFollowing}>
              <EmptyState
                icon={Newspaper}
                title="Ninguém por aqui ainda"
                message={
                  me.data && !canParticipate(me.data)
                    ? restrictionText(me.data)
                    : "Siga pessoas pela busca para ver as publicações delas aqui"
                }
              />
              <Button label="Buscar pessoas" onPress={() => router.push(searchHref())} />
            </View>
          )
        }
        bottomInset={publish ? FAB_CLEARANCE : tokens.space.lg}
      />
      {publish ? <FAB label="Nova publicação" onPress={() => router.push(newPostHref())} /> : null}
    </Screen>
  );
}

/** Convida a publicar só quem pode; senão diz o que falta (ainda não sabemos enquanto o perfil carrega). */
function emptyForYouMessage(me: Parameters<typeof canPublish>[0] | undefined): string {
  if (!me) return "Volte daqui a pouco para ver novidades.";
  if (!canParticipate(me)) return restrictionText(me);
  if (!canPublish(me)) {
    return PRIVATE_PROFILE_TEXT;
  }
  return "Seja o primeiro a publicar.";
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  iconButton: {
    width: tokens.touch.min,
    height: tokens.touch.min,
    borderRadius: tokens.radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  shortcuts: { flexDirection: "row", gap: tokens.space.md },
  shortcut: { flex: 1 },
  emptyFollowing: { gap: tokens.space.md },
});
