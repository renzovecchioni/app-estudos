import type { screen } from "@testing-library/react-native";

type Node = Extract<(typeof screen.container)["children"][number], object>;

/** O leitor de tela não chega no elemento (nem no que está dentro dele). */
const hidden = (p: Node["props"]) =>
  p["aria-hidden"] === true || p.accessibilityElementsHidden === true || p.importantForAccessibility === "no-hide-descendants";

const label = (p: Node["props"]) => String(p.accessibilityLabel ?? p["aria-label"] ?? "").trim();

/** Texto (ou rótulo) de dentro do elemento: é o nome que o leitor de tela monta quando não há rótulo próprio. */
function innerName(node: Node): string {
  return node.children
    .map((child) => {
      if (typeof child === "string") return child;
      return hidden(child.props) ? "" : label(child.props) || innerName(child);
    })
    .join("")
    .trim();
}

/**
 * Controles sem `accessibilityRole` ou sem nome acessível na árvore renderizada: tocáveis (`Pressable`,
 * `Text` com `onPress`), campos de texto e interruptores. Campo e interruptor já têm papel nativo e não
 * ganham nome do conteúdo (o `placeholder` some ao digitar), então exigem rótulo. `accessible={false}`
 * e subárvores escondidas ficam de fora. Só confere a árvore do React: não substitui o leitor de tela.
 */
export function unlabeledControls(rendered: Pick<typeof screen, "container">): string[] {
  const found: string[] = [];
  function walk(node: Node) {
    const p = node.props;
    if (hidden(p)) return;
    const type = String(node.type);
    const native = type === "TextInput" || type === "RCTSwitch";
    const pressable = !!(p.onClick || p.onPress);
    if ((native || pressable) && p.accessible !== false) {
      const where = `${type}${p.testID ? `#${p.testID}` : ""}`;
      const name = label(p) || (native ? "" : innerName(node));
      const spot = name ? ` ("${name}")` : "";
      if (!native && !(p.accessibilityRole ?? p.role)) found.push(`${where}: sem accessibilityRole`);
      else if (!name) found.push(`${where}${spot}: sem nome acessível`);
    }
    node.children.forEach((child) => typeof child !== "string" && walk(child));
  }
  walk(rendered.container);
  return found;
}
