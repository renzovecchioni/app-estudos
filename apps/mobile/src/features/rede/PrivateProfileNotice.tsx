import { useRouter } from "expo-router";
import { StyleSheet } from "react-native";

import { useMe } from "@/api/productivity";
import { canParticipate, canPublish } from "@/lib/participation";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** Por que um adulto com `username` não publica: o perfil é privado (o padrão de quem acabou de entrar). */
export const PRIVATE_PROFILE_TEXT = "Seu perfil é privado. Para publicar, deixe-o público ou só para seguidores.";

/**
 * Aviso para quem pode participar (comentar, seguir) mas não publicar. Fica separado do
 * `RestrictedBanner`, que cobre quem não pode nem participar. O controle de visibilidade do
 * perfil ainda não existe em Editar perfil (chega na Task 18).
 */
export function PrivateProfileNotice() {
  const router = useRouter();
  const { colors } = useTheme();
  const me = useMe();
  if (!me.data || !canParticipate(me.data) || canPublish(me.data)) return null;
  return (
    <Card color={colors.pastel.yellow} style={styles.card}>
      <Text tone="onPastel">{PRIVATE_PROFILE_TEXT}</Text>
      <Button label="Editar perfil" variant="ghost" onPress={() => router.push("/voce/editar-perfil")} />
    </Card>
  );
}

const styles = StyleSheet.create({ card: { gap: tokens.space.md } });
