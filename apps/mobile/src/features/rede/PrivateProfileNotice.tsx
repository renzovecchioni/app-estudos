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
 * `RestrictedBanner`, que cobre quem não pode nem participar. "Editar perfil" leva ao seletor de
 * visibilidade (Privado, Só seguidores, Público). `crossTab`: o aviso aparece fora da aba Você (ex.: aba IA):
 * abrir a edição por outra aba exige `withAnchor`, senão a aba Você fica presa nela.
 */
export function PrivateProfileNotice({ crossTab = false }: { crossTab?: boolean }) {
  const router = useRouter();
  const { colors } = useTheme();
  const me = useMe();
  if (!me.data || !canParticipate(me.data) || canPublish(me.data)) return null;
  return (
    <Card color={colors.pastel.yellow} style={styles.card}>
      <Text tone="onPastel">{PRIVATE_PROFILE_TEXT}</Text>
      <Button
        label="Editar perfil"
        variant="ghost"
        onPress={() =>
          crossTab ? router.push("/voce/editar-perfil", { withAnchor: true }) : router.push("/voce/editar-perfil")
        }
      />
    </Card>
  );
}

const styles = StyleSheet.create({ card: { gap: tokens.space.md } });
