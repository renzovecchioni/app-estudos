import { Pressable, StyleSheet, View } from "react-native";

import type { ChannelOut } from "@/api/types";
import { Badge } from "@/ui/Badge";
import { Text } from "@/ui/Text";
import { useThemedStyles, type Colors } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

type Props = { channel: ChannelOut; onOpen: () => void };

/** Canal na lista da comunidade: nome, tópico e "Privado" quando for o caso. */
export function ChannelRow({ channel, onOpen }: Props) {
  const styles = useThemedStyles(makeStyles);
  const isPrivate = channel.visibility === "private";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Abrir canal ${channel.name}${isPrivate ? ", privado" : ""}${
        channel.topic ? `. ${channel.topic}` : ""
      }`}
      onPress={onOpen}
      style={styles.row}
    >
      <View style={styles.text}>
        <Text variant="label" numberOfLines={1}>
          {`# ${channel.name}`}
        </Text>
        {channel.topic ? (
          <Text variant="caption" numberOfLines={2}>
            {channel.topic}
          </Text>
        ) : null}
      </View>
      {isPrivate ? <Badge label="Privado" /> : null}
    </Pressable>
  );
}

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: tokens.space.sm,
      minHeight: tokens.touch.button,
      paddingHorizontal: tokens.space.md,
      paddingVertical: tokens.space.sm,
      borderRadius: tokens.radius.option,
      backgroundColor: c.surface,
    },
    text: { flex: 1, gap: tokens.space.xs },
  });
