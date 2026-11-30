/**
 * A connectable port. Drag from it to another port, or click it and then click
 * the target. While connecting, legal targets glow and illegal ones dim (the
 * tooltip says why).
 */
import type { AudioEndpoint } from '../../types/graph.ts';
import { useWorkspace } from './WorkspaceContext.tsx';
import { portKey, type PortDir } from './ports.ts';

export function Port({ endpoint, dir, label, connected }: { endpoint: AudioEndpoint; dir: PortDir; label: string; connected: boolean }) {
  const ws = useWorkspace();
  const key = portKey(endpoint, dir);
  const c = ws.connecting;
  const isSource = c?.from.key === key;
  const v = c && !isSource ? c.validity.get(key) : undefined;
  const cls = ['port', dir, connected ? 'connected' : '', isSource ? 'source' : '', v ? (v.ok ? 'valid' : 'invalid') : ''].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      className={cls}
      data-port={key}
      aria-label={`${label} (${dir === 'in' ? 'input' : 'output'})${c && !isSource ? (v?.ok ? ': press to connect' : ': cannot connect') : ''}`}
      title={v && !v.ok ? v.message : `${label} ${dir === 'in' ? 'input' : 'output'}: drag to another port, or click then click the target`}
      onPointerDown={(e) => ws.beginConnect({ key, dir, endpoint }, e)}
      onKeyDown={(e) => {
        // Keyboard: Enter/Space starts or completes a pending connection.
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          ws.beginConnect({ key, dir, endpoint }, null as unknown as React.PointerEvent);
        }
      }}
    />
  );
}
