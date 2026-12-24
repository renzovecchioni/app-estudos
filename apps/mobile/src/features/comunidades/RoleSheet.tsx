import { StyleSheet, View } from "react-native";

import { useChangeRole } from "@/api/communities";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { adminErrorMessage } from "./errors";
import { MemberList } from "./admin/MemberList";
import { personHandle, personName } from "./admin/PersonRow";
import { useGuard } from "./admin/useGuard";

type Props = {
  communityId: string;
  /** Quem está promovendo: não aparece na lista. */
  selfId: string;
  /** Chamado com quem foi promovido, depois que a API aceitou. */
  onPromoted: (name: string) => void;
  onClose: () => void;
};

/**
 * Lista dos membros ativos que ainda não são administradores, para promover um deles. É o caminho do
 * último administrador que quer sair: a API recusa a saída (409) até haver outro.
 */
export function RoleSheet({ communityId, selfId, onPromoted, onClose }: Props) {
  const promote = useChangeRole();
  const guard = useGuard();
  return (
    <View style={styles.box}>
      <Text variant="heading" accessibilityRole="header">
        Quem vira administrador?
      </Text>
      <MemberList
        communityId={communityId}
        keep={(m) => m.id !== selfId && m.role !== "admin"}
        empty="Não há outros membros para promover. Convide alguém ou apague a comunidade."
        action={(m) => (
          <Button
            label="Promover"
            accessibilityLabel={`Promover ${personHandle(m)}`}
            disabled={promote.isPending}
            onPress={() => {
              promote.reset();
              guard((done) =>
                promote.mutate(
                  { communityId, userId: m.id, role: "admin" },
                  { onSuccess: () => onPromoted(personHandle(m) || personName(m)), onSettled: done },
                ),
              );
            }}
          />
        )}
      />
      <ErrorText>{promote.isError ? adminErrorMessage(promote.error) : null}</ErrorText>
      <Button label="Fechar" variant="ghost" onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({ box: { gap: tokens.space.sm } });
