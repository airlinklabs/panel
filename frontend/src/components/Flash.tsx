type FlashProps = { message?: string | null; kind?: 'error' | 'success' };

/**
 * Page notices now show through the shared notification stack in the
 * bottom-left corner. Success notices leave after 4 seconds, errors after 6.
 */
export function Flash({ message, kind = 'error' }: FlashProps) {
  if (!message) return <></>;
  const payload = JSON.stringify({
    id: `flash-${kind}`,
    key: 'flash',
    kind,
    title: kind === 'success' ? 'Done' : 'Something went wrong',
    message,
    timeout: kind === 'success' ? 4000 : 6000,
  }).replace(/</g, '\\u003c');
  const script = `(function(){if(window.notifications)window.notifications.push(${payload});})();`;
  return <script dangerouslySetInnerHTML={{ __html: script }} />;
}
