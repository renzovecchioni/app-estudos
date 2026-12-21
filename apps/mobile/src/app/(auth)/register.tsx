import { Link, useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text } from "react-native";

import { ApiError } from "@/api/client";
import { useRegister } from "@/api/hooks";
import { parseBrDate } from "@/lib/date";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function RegisterScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const register = useRegister();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [birth, setBirth] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    if (password.length < 8) return setError("A senha precisa de no mínimo 8 caracteres.");
    const birthDate = parseBrDate(birth);
    if (birthDate === "invalid") return setError("Data inválida. Use dd/mm/aaaa.");

    const body: Record<string, string> = { email: email.trim(), password };
    if (birthDate) body.birth_date = birthDate;
    try {
      await register.mutateAsync(body);
      router.replace("/");
    } catch (e) {
      if (e instanceof ApiError && e.network) setError("Sem conexão com o servidor. Tente de novo.");
      else if (e instanceof ApiError && e.status === 409) setError("E-mail já cadastrado.");
      else if (e instanceof ApiError && e.status === 429) setError("Muitas tentativas. Aguarde um pouco e tente de novo.");
      else setError("Não foi possível criar a conta. Tente de novo.");
    }
  }

  return (
    <Screen scroll>
      <Text style={styles.title}>Vamos começar</Text>
      <Text style={styles.hint}>Só e-mail e senha. O resto você preenche depois, se quiser.</Text>
      <Field label="E-mail" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" />
      <Field label="Senha" value={password} onChangeText={setPassword} secureTextEntry placeholder="Mínimo 8 caracteres" />
      <Field label="Data de nascimento (opcional)" value={birth} onChangeText={setBirth} placeholder="dd/mm/aaaa" />
      <ErrorText>{error}</ErrorText>
      <Button label="Criar conta" onPress={submit} disabled={register.isPending} />
      <Link href="/login" style={styles.link}>
        Já tenho conta
      </Link>
    </Screen>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
  title: { fontFamily: tokens.font.title, fontSize: 32, color: c.ink, marginTop: tokens.space.xl },
  hint: { fontFamily: tokens.font.body, fontSize: 15, color: c.ink },
  link: { fontFamily: tokens.font.bodyMedium, color: c.link, textAlign: "center", padding: tokens.space.md },
});
