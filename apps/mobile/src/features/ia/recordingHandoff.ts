/**
 * A gravação que a tela de preparo acabou de cadastrar, entregue à tela que grava. Só em memória, de
 * propósito: recarregar a página ou abrir o link direto não liga o microfone sozinho nem sem o aceite.
 */
export type RecordingHandoff = {
  id: string;
  subjectName: string;
  /** Minutos que restam na cota do mês; `null` se não deu para ler. */
  minutesLeft: number | null;
};

let pending: RecordingHandoff | null = null;

export const handOffRecording = (recording: RecordingHandoff): void => void (pending = recording);
export const peekHandoff = (): RecordingHandoff | null => pending;
export const clearHandoff = (): void => void (pending = null);
