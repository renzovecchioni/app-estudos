import { StyleSheet, View } from "react-native";

import type { Me } from "@/api/types";
import { ADULT_ONLY_TEXT } from "@/lib/participation";
import { Avatar } from "@/ui/Avatar";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { useAvatar } from "./useAvatar";

/** Foto de perfil: trocar e remover. Menor restrito (ou sem nascimento) não pode ter foto. */
export function AvatarSection({ me }: { me: Me }) {
  const avatar = useAvatar(me);
  const name = me.display_name ?? me.username ?? "Você";
  return (
    <View style={styles.box}>
      <View style={styles.row}>
        <Avatar name={name} size={72} fileId={me.avatar_file_id} />
        <View style={styles.actions}>
          <Button
            label="Alterar foto"
            variant="ghost"
            disabled={me.is_restricted_minor || avatar.busy}
            onPress={avatar.change}
          />
          {me.avatar_file_id ? (
            <Button label="Remover foto" variant="ghost" disabled={avatar.busy} onPress={avatar.remove} />
          ) : null}
        </View>
      </View>
      {me.is_restricted_minor ? <Text variant="caption">{ADULT_ONLY_TEXT}</Text> : null}
      {avatar.busy ? <Text variant="caption">Salvando foto…</Text> : null}
      <ErrorText>{avatar.error}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: tokens.space.sm },
  row: { flexDirection: "row", alignItems: "center", gap: tokens.space.md },
  actions: { flex: 1, gap: tokens.space.sm },
});
