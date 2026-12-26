import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { Button } from "@/ui/Button";

import { hubHref } from "./routes";

/** Voltar das telas abertas pelo hub; sem tela anterior (aberta por link), leva ao hub. */
export function BackToHub() {
  const router = useRouter();
  return (
    <View style={styles.top}>
      <Button
        label="Voltar"
        variant="ghost"
        onPress={() => (router.canGoBack() ? router.back() : router.replace(hubHref()))}
      />
    </View>
  );
}

const styles = StyleSheet.create({ top: { alignItems: "flex-start" } });
