import { useState } from "react";

import { Button } from "@/ui/Button";

type Props = { label: string; confirmLabel: string; onConfirm: () => void; disabled?: boolean };

/** Ação que não se desfaz: o primeiro toque só pede confirmação, o segundo executa. */
export function TwoTapButton({ label, confirmLabel, onConfirm, disabled }: Props) {
  const [armed, setArmed] = useState(false);
  return armed ? (
    <Button
      label={confirmLabel}
      disabled={disabled}
      onPress={() => {
        setArmed(false);
        onConfirm();
      }}
    />
  ) : (
    <Button label={label} variant="ghost" disabled={disabled} onPress={() => setArmed(true)} />
  );
}
