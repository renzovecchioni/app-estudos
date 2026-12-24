import { useRouter } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, Platform } from "react-native";

import { useMe } from "@/api/productivity";
import { CommunityForm, type FormKind } from "@/features/comunidades/CommunityForm";
import { RestrictedGroupNotice } from "@/features/comunidades/RestrictedGroupNotice";
import { communitiesHref, communityHref } from "@/features/comunidades/routes";
import { canCreatePublicCommunity } from "@/lib/participation";
import { Button } from "@/ui/Button";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { SegmentedControl } from "@/ui/SegmentedControl";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";

const KINDS: { value: FormKind; label: string }[] = [
  { value: "community", label: "Comunidade" },
  { value: "group", label: "Grupo de estudos" },
];

export default function NovaComunidadeScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const me = useMe();
  const [chosen, setChosen] = useState<FormKind>("community");
  // Aberta por link direto não há para onde voltar: vai para a lista.
  const goBack = () => (router.canGoBack() ? router.back() : router.replace(communitiesHref()));

  // Menor restrito e quem não tem nome de usuário só criam grupo privado por convite.
  const canChoose = !!me.data && canCreatePublicCommunity(me.data);
  const kind: FormKind = canChoose ? chosen : "group";

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <Screen scroll>
        {me.data ? (
          <>
            <Text variant="title" accessibilityRole="header">
              {canChoose ? "Criar" : "Grupo de estudos"}
            </Text>
            <RestrictedGroupNotice />
            {canChoose ? <SegmentedControl options={KINDS} value={chosen} onChange={setChosen} /> : null}
            <CommunityForm
              me={me.data}
              kind={kind}
              onCancel={goBack}
              // `replace`: voltar da comunidade nova não reabre o formulário já preenchido.
              onCreated={(id) => router.replace(communityHref(id))}
            />
          </>
        ) : (
          <>
            <Button label="Cancelar" variant="ghost" onPress={goBack} />
            <Text variant="title" accessibilityRole="header">
              Criar
            </Text>
            {me.isError ? <ErrorState onRetry={() => me.refetch()} /> : <Text tone="muted">Carregando…</Text>}
          </>
        )}
      </Screen>
    </KeyboardAvoidingView>
  );
}
