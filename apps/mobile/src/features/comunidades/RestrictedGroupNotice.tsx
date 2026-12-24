import { useRouter } from "expo-router";
import { StyleSheet } from "react-native";

import { useMe } from "@/api/productivity";
import type { Me } from "@/api/types";
import { canParticipate } from "@/lib/participation";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

/** O que a pessoa pode hoje e o que falta, só com o que a API realmente aplica. */
function noticeText(me: Me): string {
  const parts = ["Você pode criar comunidades privadas e entrar em outras privadas por convite."];
  if (me.is_restricted_minor) parts.push("Não pode participar de comunidades públicas nem enviar imagens.");
  // O convite é feito pelo nome de usuário: sem ele ninguém consegue convidar.
  if (!me.username) {
    parts.push(
      me.is_restricted_minor
        ? "Para receber convites, escolha um nome de usuário no perfil."
        : "Para receber convites e participar das públicas, escolha um nome de usuário no perfil.",
    );
  }
  if (me.birth_date === null) {
    parts.push("Se você tem 18 anos ou mais, informe sua data de nascimento no perfil para tirar esses limites.");
  }
  return parts.join(" ");
}

/** Aviso para menor restrito ou quem não tem nome de usuário; some para os demais e ao carregar. */
export function RestrictedGroupNotice() {
  const router = useRouter();
  const { colors } = useTheme();
  const me = useMe();
  if (!me.data || canParticipate(me.data)) return null;
  // Menor com data e nome de usuário não tem o que mudar no perfil.
  const profileHelps = !me.data.username || me.data.birth_date === null;
  return (
    <Card color={colors.pastel.yellow} style={styles.card}>
      <Text tone="onPastel">{noticeText(me.data)}</Text>
      {profileHelps ? (
        <Button label="Editar perfil" variant="ghost" onPress={() => router.push("/voce/editar-perfil")} />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({ card: { gap: tokens.space.md } });
