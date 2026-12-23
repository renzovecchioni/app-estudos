import { useRouter } from "expo-router";
import { KeyboardAvoidingView, Platform } from "react-native";

import { useMe } from "@/api/productivity";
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
  // Aberta por link direto não há para onde voltar: vai para a Rede.
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/rede"));
  const form = me.data && canPublish(me.data) ? me.data : null;
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <Screen scroll>
        {form ? (
          // O formulário tem o próprio Cancelar: ele apaga os anexos já enviados do rascunho.
          <Composer me={form} onDone={goBack} />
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
