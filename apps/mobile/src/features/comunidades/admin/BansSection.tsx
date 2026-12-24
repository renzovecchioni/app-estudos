import { ActivityIndicator, StyleSheet, View } from "react-native";

import { useBans, useUnban } from "@/api/communities";
import { listErrorMessage } from "@/features/rede/PostList";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { adminErrorMessage } from "../errors";
import { PersonRow, personName } from "./PersonRow";
import { Section } from "./Section";
import { useGuard } from "./useGuard";

type Props = { communityId: string; /** Só o administrador desbane (`canUnban`). */ canUnban: boolean };

/** Quem foi banido. O moderador lê a lista; só o administrador desfaz o banimento. */
export function BansSection({ communityId, canUnban }: Props) {
  const { colors } = useTheme();
  const bans = useBans(communityId);
  const unban = useUnban();
  const guard = useGuard();

  let body;
  if (bans.isPending) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator accessibilityRole="progressbar" accessibilityLabel="Carregando banidos" color={colors.ink} />
      </View>
    );
  } else if (bans.isError) {
    body = <ErrorState message={listErrorMessage(bans.error)} onRetry={() => bans.refetch()} />;
  } else if (bans.data.length === 0) {
    body = <Text tone="muted">Ninguém foi banido.</Text>;
  } else {
    body = bans.data.map((banned) => (
      <PersonRow key={banned.id} person={banned}>
        {canUnban ? (
          <Button
            label="Desbanir"
            accessibilityLabel={`Desbanir ${personName(banned)}`}
            variant="ghost"
            disabled={unban.isPending}
            onPress={() => {
              unban.reset();
              guard((done) => unban.mutate({ communityId, userId: banned.id }, { onSettled: done }));
            }}
          />
        ) : null}
      </PersonRow>
    ));
  }

  return (
    <Section title="Banidos">
      {!canUnban ? <Text variant="caption">Só um administrador pode desbanir.</Text> : null}
      {body}
      <ErrorText>{unban.isError ? adminErrorMessage(unban.error) : null}</ErrorText>
    </Section>
  );
}

const styles = StyleSheet.create({ center: { padding: tokens.space.lg, alignItems: "center" } });
