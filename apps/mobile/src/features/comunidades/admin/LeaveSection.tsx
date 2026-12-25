import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { ApiError } from "@/api/client";
import { useLeave } from "@/api/communities";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { adminErrorMessage } from "../errors";
import { RoleSheet } from "../RoleSheet";
import { communitiesHref } from "../routes";
import { Section } from "./Section";
import { TwoTapButton } from "./TwoTapButton";
import { useGuard } from "./useGuard";

type Props = { communityId: string; communityName: string; isAdmin: boolean; selfId: string };

/**
 * Sair da comunidade (dois toques). Se a API recusa porque sou o último administrador (409), a tela
 * mostra o motivo e oferece promover outro; depois de promover é só sair de novo.
 */
export function LeaveSection({ communityId, communityName, isAdmin, selfId }: Props) {
  const router = useRouter();
  const leave = useLeave();
  const guard = useGuard();
  const [promoting, setPromoting] = useState(false);
  const [promoted, setPromoted] = useState<string | null>(null);
  const blockedByLastAdmin = isAdmin && leave.error instanceof ApiError && leave.error.status === 409;

  return (
    <Section title="Sair da comunidade">
      <TwoTapButton
        label="Sair da comunidade"
        question={`Sair de ${communityName}?`}
        confirmLabel="Confirmar saída"
        busy={leave.isPending}
        onConfirm={() => {
          setPromoted(null);
          leave.reset();
          guard((done) =>
            leave.mutate(communityId, { onSuccess: () => router.dismissTo(communitiesHref()), onSettled: done }),
          );
        }}
      />
      <ErrorText>{leave.isError ? adminErrorMessage(leave.error, "leave") : null}</ErrorText>
      {promoted ? <Text accessibilityRole="text">{`${promoted} agora é administrador. Você já pode sair.`}</Text> : null}
      {blockedByLastAdmin && !promoting ? (
        <Button label="Promover outro administrador" variant="ghost" onPress={() => setPromoting(true)} />
      ) : null}
      {promoting ? (
        <View style={styles.sheet}>
          <RoleSheet
            communityId={communityId}
            selfId={selfId}
            onClose={() => setPromoting(false)}
            onPromoted={(name) => {
              setPromoting(false);
              setPromoted(name);
              leave.reset();
            }}
          />
        </View>
      ) : null}
    </Section>
  );
}

const styles = StyleSheet.create({ sheet: { gap: tokens.space.sm } });
