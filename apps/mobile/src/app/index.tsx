import { Redirect } from "expo-router";

import { useSession } from "@/api/session";

/**
 * A raiz leva à aba Você (Hoje + desempenho); a Rede é a primeira aba, mas ainda está em construção.
 * Sem sessão, vai direto ao login: `/voce` fica atrás de um guard e o redirecionamento a ela não navega.
 */
export default function Index() {
  const { status } = useSession();
  return <Redirect href={status === "in" ? "/voce" : "/login"} />;
}
