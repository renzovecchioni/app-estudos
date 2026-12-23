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

/** O que falta para participar, só com o que o app realmente exige (ler, apoiar e salvar seguem livres). */
export function restrictionText(me: Me): string {
  const noBirth = me.birth_date === null;
  const noUsername = !me.username;
  let need: string;
  if (noBirth && noUsername) {
    need = "informe sua data de nascimento (18 anos ou mais) e escolha um nome de usuário";
  } else if (noBirth) {
    need = "informe sua data de nascimento (18 anos ou mais) no perfil";
  } else if (me.is_restricted_minor) {
    need = noUsername
      ? "é preciso ter 18 anos ou mais e escolher um nome de usuário no perfil"
      : "é preciso ter 18 anos ou mais";
  } else {
    need = "escolha um nome de usuário no perfil";
  }
  return `Para publicar, comentar e seguir, ${need}. Você pode ler, apoiar e salvar publicações.`;
}

/** Aviso para quem ainda não pode participar da Rede; some para quem pode (e enquanto carrega). */
export function RestrictedBanner() {
  const router = useRouter();
  const { colors } = useTheme();
  const me = useMe();
  if (!me.data || canParticipate(me.data)) return null;
  return (
    <Card color={colors.pastel.yellow} style={styles.card}>
      <Text tone="onPastel">{restrictionText(me.data)}</Text>
      <Button label="Editar perfil" variant="ghost" onPress={() => router.push("/voce/editar-perfil")} />
    </Card>
  );
}

const styles = StyleSheet.create({ card: { gap: tokens.space.md } });
