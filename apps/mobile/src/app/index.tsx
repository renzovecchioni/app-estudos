import { Redirect } from "expo-router";

/** A raiz leva à aba Você (Hoje + desempenho); a Rede é a primeira aba, mas ainda está em construção. */
export default function Index() {
  return <Redirect href="/voce" />;
}
