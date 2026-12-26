import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, Platform } from "react-native";

import { useMe } from "@/api/productivity";
import { clearShare, peekShare } from "@/features/ia/aiShare";
import { Composer } from "@/features/rede/Composer";
import { PrivateProfileNotice } from "@/features/rede/PrivateProfileNotice";
import { RestrictedBanner } from "@/features/rede/RestrictedBanner";
import { canPublish } from "@/lib/participation";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";

export default function NovaPublicacaoScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const me = useMe();
  // Aberta pela aba IA ("Compartilhar" numa resposta): a rota leva só o id; o texto vem de `aiShare`.
  const { aiMessageId } = useLocalSearchParams<{ aiMessageId?: string }>();
  const [aiShare] = useState(() => (aiMessageId ? peekShare(aiMessageId) : null));
  // Aberta por link direto não há para onde voltar: vai para a Rede.
  const goBack = () => {
    clearShare();
    if (router.canGoBack()) router.back();
    else router.replace("/rede");
  };
  const form = me.data && canPublish(me.data) ? me.data : null;
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <Screen scroll>
        {form ? (
          // O formulário tem o próprio Cancelar: ele apaga os anexos já enviados do rascunho.
          <Composer me={form} onDone={goBack} aiShare={aiShare} />
        ) : (
          <>
            <Button label="Cancelar" variant="ghost" onPress={goBack} />
            <Text variant="title" accessibilityRole="header">
              Nova publicação
            </Text>
            {me.isError ? (
              <ErrorState onRetry={() => me.refetch()} />
            ) : !me.data ? (
              <Text tone="muted">Carregando…</Text>
            ) : (
              <>
                <RestrictedBanner />
                <PrivateProfileNotice />
              </>
            )}
          </>
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}
