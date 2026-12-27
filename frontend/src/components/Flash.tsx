type FlashProps = { message?: string | null; kind?: 'error' | 'success' };

export function Flash({ message, kind = 'error' }: FlashProps) {
  if (!message) return <></>;
  return <div class={`flash flash-${kind}`} role="status">{message}</div>;
}
