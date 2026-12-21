import { Link, useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text } from "react-native";

import { ApiError } from "@/api/client";
import { useLogin } from "@/api/hooks";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { Field } from "@/ui/Field";
import { Screen } from "@/ui/Screen";
import { useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

export default function LoginScreen() {
  const styles = useThemedStyles(makeStyles);
  const router = useRouter();
  const login = useLogin();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    try {
      await login.mutateAsync({ email: email.trim(), password });
      router.replace("/");
    } catch (e) {
      if (e instanceof ApiError && e.network) setError("Sem conexão com o servidor. Tente de novo.");
      else if (e instanceof ApiError && e.status === 401) setError("E-mail ou senha incorretos.");
      else if (e instanceof ApiError && e.status === 429) setError("Muitas tentativas. Aguarde um pouco e tente de novo.");
      else setError("Não foi possível entrar. Tente de novo.");
    }
  }

  return (
    <Screen scroll>
      <Text style={styles.title}>Que bom te ver de novo</Text>
      <Field label="E-mail" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" />
      <Field label="Senha" value={password} onChangeText={setPassword} secureTextEntry />
      <ErrorText>{error}</ErrorText>
      <Button label="Entrar" onPress={submit} disabled={login.isPending} />
      <Link href="/register" style={styles.link}>
        Ainda não tenho conta
      </Link>
    </Screen>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
  title: { fontFamily: tokens.font.title, fontSize: 32, color: c.ink, marginTop: tokens.space.xl },
  link: { fontFamily: tokens.font.bodyMedium, color: c.link, textAlign: "center", padding: tokens.space.md },
});
