import { Ellipsis } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useIsBlocking } from "@/api/social";
import { Button } from "@/ui/Button";
import { Text } from "@/ui/Text";
import { useTheme } from "@/ui/theme";
import { tokens } from "@/ui/tokens";

import { BlockPanel } from "./BlockPanel";
import { ReportForm } from "./ReportForm";
import { Sheet } from "./Sheet";

type Panel = "closed" | "menu" | "report" | "block";

type Props = {
  userId: string;
  /** "@usuario" ou o nome de quem se está vendo. */
  handle: string;
  /** Chamado depois de bloquear: a tela sai do perfil (ele passa a responder 404). */
  onLeave: () => void;
};

/** Menu do perfil de outra pessoa: Denunciar e Bloquear (as mesmas etapas do menu da publicação). */
export function ProfileMenu({ userId, handle, onLeave }: Props) {
  const { colors } = useTheme();
  const [panel, setPanel] = useState<Panel>("closed");
  const blocking = useIsBlocking();
  const close = () => setPanel("closed");
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Menu do perfil"
        onPress={() => setPanel("menu")}
        style={[styles.trigger, { backgroundColor: colors.surface }]}
      >
        <Ellipsis size={22} color={colors.ink} />
      </Pressable>
      <Sheet visible={panel !== "closed"} onClose={close} locked={blocking}>
        {panel === "menu" ? (
          <View style={styles.box}>
            <Text variant="heading" accessibilityRole="header">
              Opções do perfil
            </Text>
            <Button label="Denunciar" variant="ghost" onPress={() => setPanel("report")} />
            <Button label={`Bloquear ${handle}`} variant="ghost" onPress={() => setPanel("block")} />
            <Button label="Fechar" onPress={close} />
          </View>
        ) : null}
        {panel === "report" ? <ReportForm targetType="user" targetId={userId} onClose={close} /> : null}
        {panel === "block" ? (
          <BlockPanel
            userId={userId}
            handle={handle}
            onCancel={close}
            onBlocked={() => {
              close();
              onLeave();
            }}
          />
        ) : null}
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  trigger: {
    width: tokens.touch.min,
    height: tokens.touch.min,
    borderRadius: tokens.radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  box: { gap: tokens.space.md },
});
