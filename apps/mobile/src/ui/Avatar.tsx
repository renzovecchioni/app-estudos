import { useState } from "react";
import { Image, StyleSheet, View } from "react-native";

import { useFileUrl } from "@/api/social";

import { Text } from "./Text";
import { subjectColor } from "./subjectColor";

function initialsOf(name: string): string {
  return name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
}

function Initials({ name, size }: { name: string; size: number }) {
  return (
    <Text variant="heading" tone="onPastel" style={{ fontSize: size * 0.4 }}>
      {initialsOf(name) || "?"}
    </Text>
  );
}

/** A foto vem por URL assinada; enquanto não chega, ou se falhar, ficam as iniciais. */
function Photo({ name, size, fileId }: { name: string; size: number; fileId: string }) {
  const url = useFileUrl(fileId);
  // A falha vale só para a URL que falhou: a renovada (a anterior venceu) tem nova chance.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!url.data || failedUrl === url.data) return <Initials name={name} size={size} />;
  return (
    <Image
      testID="avatar-photo"
      accessible={false}
      source={{ uri: url.data }}
      onError={() => setFailedUrl(url.data)}
      style={{ width: size, height: size, borderRadius: size / 2 }}
    />
  );
}

/** Foto de perfil (`fileId`) ou iniciais num círculo pastel. */
export function Avatar({ name, size, fileId }: { name: string; size: number; fileId?: string | null }) {
  return (
    <View
      accessibilityLabel={`Iniciais de ${name}`}
      style={[
        styles.circle,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: subjectColor(name).bg },
      ]}
    >
      {fileId ? <Photo key={fileId} name={name} size={size} fileId={fileId} /> : <Initials name={name} size={size} />}
    </View>
  );
}

const styles = StyleSheet.create({
  circle: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
});
