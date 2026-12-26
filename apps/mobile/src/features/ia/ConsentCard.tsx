import { useState } from "react";
import { StyleSheet } from "react-native";

import { aiErrorMessage, useAcceptConsent } from "@/api/ai";
import { useMe } from "@/api/productivity";
import type { AiConsent } from "@/api/types";
import { Button } from "@/ui/Button";
import { Card } from "@/ui/Card";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { HistorySwitch } from "./HistoryToggle";

/**
 * Aceite dos termos da IA, com o que importa dito sem rodeio: o que a pessoa envia vai a um provedor
 * externo, e o áudio de aula é transcrito no servidor do app. O texto completo (o da versão que ela
 * aceita) fica a um toque. Sem o aceite, nenhuma rota de IA responde.
 */
export function ConsentCard({ consent }: { consent: AiConsent }) {
  const accept = useAcceptConsent();
  const me = useMe();
  const [history, setHistory] = useState(false);
  const [full, setFull] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    try {
      await accept.mutateAsync(consent.can_use_history && history);
    } catch (e) {
      setError(aiErrorMessage(e, { timezone: me.data?.timezone }).text);
    }
  }

  return (
    <Card style={styles.card}>
      <Text variant="heading">Antes de usar a IA</Text>
      {consent.revoked_at ? (
        <Text>Você revogou o consentimento. Aceite de novo para voltar a usar a IA.</Text>
      ) : consent.terms_version && consent.terms_version !== consent.text_version ? (
        <Text>Os termos mudaram desde o seu aceite. Leia e aceite de novo para continuar usando a IA.</Text>
      ) : null}
      <Text>
        O que você envia à IA (perguntas, fotos, PDFs e materiais) vai a um provedor externo de IA (Anthropic)
        para gerar a resposta.
      </Text>
      <Text>
        O áudio de aulas é transcrito no servidor do app; só o texto transcrito vai ao provedor externo.
      </Text>
      <Text>
        O app não acrescenta por conta própria posts, mensagens nem dados de outras pessoas. Mas o que você
        escolhe enviar, como uma questão da Rede, um post salvo ou um texto colado, vai como está ao provedor e
        pode ter conteúdo de outras pessoas.
      </Text>
      <Text>As respostas são geradas por IA e podem conter erros: confira antes de confiar.</Text>
      <Button
        label={full ? "Ocultar o texto completo" : "Ler o texto completo"}
        variant="ghost"
        onPress={() => setFull((v) => !v)}
      />
      {full ? (
        <>
          <Text variant="caption">{`Versão ${consent.text_version}`}</Text>
          <Text>{consent.text}</Text>
        </>
      ) : null}
      <HistorySwitch value={history} onChange={setHistory} canUse={consent.can_use_history} />
      <ErrorText>{error}</ErrorText>
      <Button label="Aceitar e continuar" onPress={() => void submit()} disabled={accept.isPending} />
    </Card>
  );
}

const styles = StyleSheet.create({ card: { gap: tokens.space.md } });
