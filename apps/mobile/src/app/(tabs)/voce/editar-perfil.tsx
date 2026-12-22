import { useRouter } from "expo-router";
import { useState } from "react";

import { ApiError } from "@/api/client";
import { useMe, useUpdateProfile } from "@/api/productivity";
import type { Me, ProfilePatch } from "@/api/types";
import { parseBrDate } from "@/lib/date";
import { Button } from "@/ui/Button";
import { ErrorState, ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { Text } from "@/ui/Text";

const USERNAME_RE = /^[a-z0-9_]{3,30}$/;

/** "2001-03-09" -> "09/03/2001" (sem Date: nada de fuso). */
function isoToBr(iso: string | null): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

export default function EditarPerfilScreen() {
  const me = useMe();
  if (me.isError) return <Screen><ErrorState onRetry={() => me.refetch()} /></Screen>;
  if (!me.data) return <Screen><Text>Carregando…</Text></Screen>;
  return <ProfileForm me={me.data} />;
}

function ProfileForm({ me }: { me: Me }) {
  const router = useRouter();
  const update = useUpdateProfile();
  const [name, setName] = useState(me.display_name ?? "");
  const [username, setUsername] = useState(me.username ?? "");
  const [bio, setBio] = useState(me.bio ?? "");
  const [birth, setBirth] = useState(isoToBr(me.birth_date));
  const [error, setError] = useState<string | null>(null);

  const cleanName = name.trim() || null;
  const cleanUsername = username.trim().toLowerCase() || null;
  const cleanBio = bio.trim() || null;
  const parsedBirth = parseBrDate(birth);

  const patch: ProfilePatch = {};
  if (cleanName !== me.display_name) patch.display_name = cleanName;
  if (cleanUsername !== me.username) patch.username = cleanUsername;
  if (cleanBio !== me.bio) patch.bio = cleanBio;
  if (parsedBirth !== "invalid" && parsedBirth !== me.birth_date) patch.birth_date = parsedBirth;
  const changed = Object.keys(patch).length > 0 || parsedBirth === "invalid";

  async function save() {
    setError(null);
    if (parsedBirth === "invalid") return setError("Data inválida. Use dd/mm/aaaa.");
    if (cleanUsername && !USERNAME_RE.test(cleanUsername))
      return setError("Nome de usuário: 3 a 30 letras minúsculas, números ou _.");
    try {
      await update.mutateAsync(patch);
      router.back();
    } catch (e) {
      if (e instanceof ApiError && e.network) setError("Sem conexão com o servidor. Tente de novo.");
      else if (e instanceof ApiError && e.status === 409) setError("Esse nome de usuário já está em uso.");
      else if (e instanceof ApiError && e.status === 422) setError("Confira os campos e tente de novo.");
      else setError("Não foi possível salvar. Tente de novo.");
    }
  }

  return (
    <Screen scroll>
      <Text variant="title">Editar perfil</Text>
      <Field label="Nome de exibição" value={name} onChangeText={setName} maxLength={60} />
      <Field label="Nome de usuário" value={username} onChangeText={setUsername} autoCapitalize="none" maxLength={30} />
      <Field label="Bio" value={bio} onChangeText={setBio} maxLength={280} multiline />
      <Field label="Data de nascimento" value={birth} onChangeText={setBirth} placeholder="dd/mm/aaaa" />
      <ErrorText>{error}</ErrorText>
      <Button label="Salvar" onPress={save} disabled={!changed || update.isPending} />
      <Button label="Cancelar" variant="ghost" onPress={() => router.back()} />
    </Screen>
  );
}
