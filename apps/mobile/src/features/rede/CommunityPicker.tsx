import { useMemo } from "react";
import { StyleSheet, View } from "react-native";

import { useCommunities } from "@/api/communities";
import type { CommunityOut } from "@/api/types";
import { Chip } from "@/ui/Chip";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

/**
 * Comunidades onde posso publicar: públicas em que sou membro ativo (a API recusa o resto). Vem de
 * `scope=mine`; enquanto carrega, se falhar ou se não houver nenhuma, é `null` e nada aparece, para
 * nunca atrapalhar a publicação.
 */
export function usePublishableCommunities(): CommunityOut[] | null {
  const mine = useCommunities("mine");
  return useMemo(() => {
    if (!mine.data) return null;
    const seen = new Set<string>();
    return mine.data.pages
      .flatMap((p) => p.items)
      .filter((c) => c.visibility === "public" && c.my_status === "active" && !seen.has(c.id) && !!seen.add(c.id));
  }, [mine.data]);
}

type Props = { options: CommunityOut[] | null; value: string | null; onChange: (id: string | null) => void };

/** O `value` que deixou de estar na lista (saí da comunidade) ainda aparece, para poder ser trocado. */
export function CommunityPicker({ options, value, onChange }: Props) {
  const gone = value !== null && !(options ?? []).some((c) => c.id === value);
  if (!gone && (!options || options.length === 0)) return null;
  return (
    <View style={styles.group}>
      <Text variant="label">Publicar em uma comunidade</Text>
      <View style={styles.row}>
        <Chip label="Nenhuma" accessibilityLabel="Nenhuma comunidade" active={value === null} onPress={() => onChange(null)} />
        {(options ?? []).map((c) => (
          <Chip
            key={c.id}
            label={c.name}
            accessibilityLabel={`Comunidade ${c.name}`}
            active={c.id === value}
            onPress={() => onChange(c.id)}
          />
        ))}
      </View>
      {gone ? (
        <Text variant="caption">
          A comunidade escolhida não está mais disponível para publicar. Escolha “Nenhuma” ou outra.
        </Text>
      ) : (
        <Text variant="caption">
          A comunidade aparece como selo na publicação. Quem pode ver continua sendo o que você escolher em “Quem pode
          ver”.
        </Text>
      )}
    </View>
  );
}

/** Há uma comunidade escolhida que não está mais entre as que posso usar? Bloqueia a publicação. */
export const communityGone = (options: CommunityOut[] | null, value: string | null): boolean =>
  value !== null && !!options && !options.some((c) => c.id === value);

const styles = StyleSheet.create({
  group: { gap: tokens.space.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: tokens.space.sm },
});
