import { useState } from "react";

import { Button } from "@/ui/Button";

type Props = {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  /** Só numa lista, onde vários botões iguais precisam dizer a qual item se referem. */
  accessibilityLabel?: string;
  confirmAccessibilityLabel?: string;
};

/** Ação que não se desfaz: o primeiro toque só pede confirmação, o segundo executa. */
export function TwoTapButton({ label, confirmLabel, onConfirm, disabled, accessibilityLabel, confirmAccessibilityLabel }: Props) {
  const [armed, setArmed] = useState(false);
  return armed ? (
    <Button
      label={confirmLabel}
      accessibilityLabel={confirmAccessibilityLabel}
      disabled={disabled}
      onPress={() => {
        setArmed(false);
        onConfirm();
      }}
    />
  ) : (
    <Button label={label} variant="ghost" accessibilityLabel={accessibilityLabel} disabled={disabled} onPress={() => setArmed(true)} />
  );
}
