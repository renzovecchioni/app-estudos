import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useBan, useChangeRole, useRemoveMember } from "@/api/communities";
import { socialErrorMessage } from "@/api/social";
import type { MemberOut, Role } from "@/api/types";
import { authorHandle, authorName } from "@/features/rede/AuthorLine";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Text } from "@/ui/Text";
import { tokens } from "@/ui/tokens";

import { ROLE_LABEL } from "./labels";
import { canBanMember, canChangeRole, canRemoveMember, roleChoices } from "./permissions";

type Step = "closed" | "menu" | "role" | "remove" | "ban";

type Props = {
  communityId: string;
  member: MemberOut;
  /** Meu papel ativo nesta comunidade. */
  actorRole: Role | null;
  isSelf: boolean;
};

const MAKE_LABEL: Record<Role, string> = {
  admin: "Tornar administrador",
  moderator: "Tornar moderador",
  member: "Tornar membro",
};

/**
 * Ações sobre um membro, só as que a API permitiria ao meu papel (`permissions.ts`). Remover e banir
 * pedem dois toques; o erro da API aparece como texto e o painel continua aberto.
 */
export function MemberMenu({ communityId, member, actorRole, isSelf }: Props) {
  const [step, setStep] = useState<Step>("closed");
  const remove = useRemoveMember();
  const ban = useBan();
  const changeRole = useChangeRole();
  const name = authorName(member);

  const mayRemove = canRemoveMember(actorRole, member.role, isSelf);
  const mayBan = canBanMember(actorRole, member.role, isSelf);
  const mayChangeRole = canChangeRole(actorRole, isSelf);
  if (!mayRemove && !mayBan && !mayChangeRole) return null;

  const busy = remove.isPending || ban.isPending || changeRole.isPending;
  const failure = [remove, ban, changeRole].find((mutation) => mutation.isError)?.error;
  const open = (next: Step) => {
    remove.reset();
    ban.reset();
    changeRole.reset();
    setStep(next);
  };
  const close = () => open("closed");
  const target = { communityId, userId: member.id };

  if (step === "closed") {
    return (
      <Button
        label="Ações"
        accessibilityLabel={`Ações de ${name}`}
        variant="ghost"
        onPress={() => open("menu")}
      />
    );
  }

  const handle = authorHandle(member);
  return (
    <View style={styles.box}>
      {step === "menu" ? (
        <>
          {mayChangeRole ? <Button label="Mudar papel" variant="ghost" onPress={() => open("role")} /> : null}
          {mayRemove ? <Button label="Remover da comunidade" variant="ghost" onPress={() => open("remove")} /> : null}
          {mayBan ? <Button label="Banir da comunidade" variant="ghost" onPress={() => open("ban")} /> : null}
          <Button label="Fechar" variant="ghost" onPress={close} />
        </>
      ) : null}
      {step === "role" ? (
        <>
          <Text variant="label">{`Papel atual de ${handle}: ${ROLE_LABEL[member.role]}`}</Text>
          {roleChoices(member.role).map((role) => (
            <Button
              key={role}
              label={MAKE_LABEL[role]}
              variant="ghost"
              disabled={busy}
              onPress={() => changeRole.mutate({ ...target, role }, { onSuccess: close })}
            />
          ))}
          <Button label="Cancelar" variant="ghost" disabled={busy} onPress={close} />
        </>
      ) : null}
      {step === "remove" ? (
        <>
          <Text variant="heading" accessibilityRole="header">{`Remover ${handle}?`}</Text>
          <Text>A pessoa sai da comunidade e dos canais privados, e pode voltar pelas regras normais de entrada.</Text>
          <Button label="Confirmar remoção" disabled={busy} onPress={() => remove.mutate(target, { onSuccess: close })} />
          <Button label="Cancelar" variant="ghost" disabled={busy} onPress={close} />
        </>
      ) : null}
      {step === "ban" ? (
        <>
          <Text variant="heading" accessibilityRole="header">{`Banir ${handle}?`}</Text>
          <Text>A pessoa sai da comunidade e não consegue voltar. Só um administrador pode desfazer.</Text>
          <Button label="Confirmar banimento" disabled={busy} onPress={() => ban.mutate(target, { onSuccess: close })} />
          <Button label="Cancelar" variant="ghost" disabled={busy} onPress={close} />
        </>
      ) : null}
      <ErrorText>{failure ? socialErrorMessage(failure) : null}</ErrorText>
    </View>
  );
}

const styles = StyleSheet.create({ box: { gap: tokens.space.sm } });
