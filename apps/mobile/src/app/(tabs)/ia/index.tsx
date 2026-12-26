import { Lock } from "lucide-react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { aiErrorMessage, useAiUsage, useConsent } from "@/api/ai";
import { useMe } from "@/api/productivity";
import { ConsentCard } from "@/features/ia/ConsentCard";
import { HUB_CARDS, type HubCard } from "@/features/ia/hubCards";
import { askTutorHref } from "@/features/ia/routes";
import { clearAsk, takeAsk } from "@/features/ia/tutorAsk";
import { isProviderUnavailable, ProviderBanner } from "@/features/ia/ProviderBanner";
import { UsageMeter } from "@/features/ia/UsageMeter";
import { useRefetchOnFocus } from "@/lib/useRefetchOnFocus";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorState } from "@/ui/ErrorState";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function IaScreen() {
  const router = useRouter();
  const consent = useConsent();
  const usage = useAiUsage();
  const me = useMe();
  useRefetchOnFocus(consent.refetch);
  useRefetchOnFocus(usage.refetch);

  // Quem veio pedir ao Tutor sem o aceite volta aqui, aceita e segue com a mesma questão. Só vale com o
  // consentimento já relido: o do cache pode estar velho (revogado em outro aparelho) e daria um laço.
  const accepted = consent.data?.accepted === true;
  const settled = !consent.isFetching;
  useEffect(() => {
    if (!accepted || !settled) return;
    const ask = takeAsk();
    if (ask) router.push(askTutorHref(ask));
  }, [accepted, settled, router]);
  // Sair daqui sem aceitar é desistir: a pergunta não pode disparar num aceite posterior qualquer.
  const acceptedRef = useRef(accepted);
  acceptedRef.current = accepted;
  useFocusEffect(
    useCallback(
      () => () => {
        if (!acceptedRef.current) clearAsk();
      },
      [],
    ),
  );

  const timezone = me.data?.timezone;
  const unavailable = isProviderUnavailable(usage.data, usage.error);
  // Erro de uso que não é "IA fora do ar" (rede, 500): pede nova tentativa em vez de fingir que tudo certo.
  const usageFailed = usage.isError && !unavailable;

  const refresh = () => Promise.all([consent.refetch(), usage.refetch()]);

  if (consent.isError) {
    return (
      <Screen>
        <Text variant="title">IA</Text>
        <ErrorState message={aiErrorMessage(consent.error, { timezone }).text} onRetry={() => consent.refetch()} />
      </Screen>
    );
  }

  // Os cartões só aparecem com o aceite e o uso resolvidos: cada um sempre mostra o seu estado real.
  const ready = consent.data !== undefined && !usage.isPending;

  return (
    <Screen scroll onRefresh={refresh}>
      <Text variant="title">IA</Text>
      <ProviderBanner usage={usage.data} error={usage.error} />
      {!ready ? <Text>Carregando…</Text> : null}
      {ready && !accepted ? <ConsentCard consent={consent.data!} /> : null}
      {ready ? (
        <View style={styles.cards}>
          {HUB_CARDS.map((card) => (
            <HubCardView
              key={card.key}
              card={card}
              reason={accepted ? (unavailable ? "IA indisponível agora" : card.href === null ? "Em breve nesta fase" : null) : "Aceite os termos para usar"}
              onOpen={() => card.href && router.push(card.href)}
            />
          ))}
        </View>
      ) : null}

      {usageFailed ? (
        <ErrorState message={aiErrorMessage(usage.error, { timezone }).text} onRetry={() => usage.refetch()} />
      ) : null}
      {usage.data ? (
        <Card style={styles.meters}>
          <Text variant="heading">Seu uso da IA</Text>
          <UsageMeter label="Mensagens do Tutor hoje" meter={usage.data.daily_chat} timezone={timezone} />
          <UsageMeter label="Criações de material hoje" meter={usage.data.daily_generations} timezone={timezone} />
          <UsageMeter label="Tokens neste mês" meter={usage.data.monthly_tokens} timezone={timezone} />
          <UsageMeter
            label="Minutos de gravação neste mês"
            meter={usage.data.monthly_recording_minutes}
            timezone={timezone}
          />
          <Text variant="caption">Limites gratuitos provisórios: podem mudar.</Text>
        </Card>
      ) : null}

      <Button
        label="Preferências de aprendizado"
        variant="ghost"
        onPress={() => router.push("/ia/preferencias")}
      />
      <Button label="Privacidade e dados" variant="ghost" onPress={() => router.push("/ia/privacidade")} />
    </Screen>
  );
}

/** Cartão aberto (`reason` nulo) é botão; fechado não é botão e diz o motivo na própria tela. */
function HubCardView({ card, reason, onOpen }: { card: HubCard; reason: string | null; onOpen: () => void }) {
  const { colors } = useTheme();
  const { Icon } = card;
  const body = (
    <>
      <Icon size={28} color={colors.onPastel} strokeWidth={1.75} />
      <Text variant="heading" tone="onPastel">
        {card.title}
      </Text>
      <Text tone="onPastelMuted">{card.description}</Text>
      {reason ? (
        <View style={styles.reason}>
          <Lock size={14} color={colors.onPastelMuted} />
          <Text variant="label" tone="onPastelMuted">
            {reason}
          </Text>
        </View>
      ) : null}
    </>
  );
  if (reason === null) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${card.title}. ${card.description}`}
        onPress={onOpen}
        testID={`hub-card-${card.key}`}
      >
        <Card color={colors.pastel[card.color]} style={styles.card}>
          {body}
        </Card>
      </Pressable>
    );
  }
  // Fechado: sem opacidade (ela derrubaria o contraste do texto), só borda tracejada, cadeado e o motivo
  // escrito. Um elemento só, com o motivo no rótulo, para o leitor de tela ler o estado junto do nome.
  return (
    <Card
      testID={`hub-card-${card.key}`}
      color={colors.pastel[card.color]}
      style={[styles.card, styles.closed, { borderColor: colors.onPastelMuted }]}
      accessible
      accessibilityLabel={`${card.title}. ${card.description} ${reason}.`}
      accessibilityState={{ disabled: true }}
    >
      {body}
    </Card>
  );
}

const styles = StyleSheet.create({
  cards: { gap: tokens.space.md },
  card: { gap: tokens.space.sm },
  closed: { borderWidth: 2, borderStyle: "dashed" },
  reason: { flexDirection: "row", alignItems: "center", gap: tokens.space.xs },
  meters: { gap: tokens.space.md },
});
