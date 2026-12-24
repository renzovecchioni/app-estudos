import { Users } from "lucide-react-native";

import { EmptyState } from "@/ui/EmptyState";

/** O mesmo estado para id desconhecido, comunidade apagada, privada, banido ou sem acesso: sem pistas. */
export function CommunityNotFound() {
  return (
    <EmptyState
      icon={Users}
      title="Comunidade não encontrada"
      message="Ela pode ter sido apagada ou ser visível só para quem participa."
    />
  );
}
