import { View } from "react-native";

import { socialErrorMessage, useFollow, useUnfollow } from "@/api/social";
import type { PublicProfile } from "@/api/types";
import { Button } from "@/ui/Button";
import { ErrorText } from "@/ui/ErrorState";
import { tokens } from "@/ui/tokens";

/** O texto e a chamada de cada estado do seguimento: nenhum, pedido pendente ou aceito. */
function describe(profile: PublicProfile): { label: string; follow: boolean } {
  switch (profile.relationship.following) {
    case "accepted":
      return { label: "Seguindo", follow: false };
    case "pending":
      return { label: "Pedido enviado — cancelar", follow: false };
    default:
      return { label: profile.visibility === "followers" ? "Pedir para seguir" : "Seguir", follow: true };
  }
}

/** Seguir, pedir para seguir, cancelar o pedido ou deixar de seguir. O servidor decide o resultado. */
export function FollowButton({ profile }: { profile: PublicProfile }) {
  const follow = useFollow();
  const unfollow = useUnfollow();
  const { label, follow: wantsFollow } = describe(profile);
  const mutation = wantsFollow ? follow : unfollow;
  const username = profile.username;
  if (!username) return null; // sem @usuario não há como seguir (o servidor também recusa)
  const busy = follow.isPending || unfollow.isPending;
  // Só o erro da última ação: depois de trocar de estado, o anterior não vale mais.
  const failure = follow.isError ? follow.error : unfollow.isError ? unfollow.error : null;
  return (
    <View style={{ gap: tokens.space.sm }}>
      <ErrorText>{failure ? socialErrorMessage(failure) : null}</ErrorText>
      <Button
        label={label}
        variant={wantsFollow ? "primary" : "ghost"}
        disabled={busy}
        onPress={() => {
          follow.reset();
          unfollow.reset();
          mutation.mutate(username);
        }}
      />
    </View>
  );
}
