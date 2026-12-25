import { View } from "react-native";

import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { RestrictedGroupNotice } from "./RestrictedGroupNotice";

/**
 * Para quem não pode descobrir comunidades públicas (menor restrito ou sem nome de usuário): diz o
 * que a descoberta exige e mostra o aviso do perfil. A API devolve lista vazia para essas pessoas,
 * então o texto não pode dar a entender que não há comunidades.
 */
export function DiscoverRestricted() {
  return (
    <View style={{ gap: tokens.space.md }}>
      <Text>
        Descobrir comunidades públicas exige ter 18 anos ou mais, com a data de nascimento informada, e um nome de
        usuário no perfil.
      </Text>
      <RestrictedGroupNotice />
    </View>
  );
}
