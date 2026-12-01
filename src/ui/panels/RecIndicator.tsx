/**
 * Top-bar recording control (M7): ● Rec starts recording at once (starting the
 * audio if needed); while recording it shows a pulsing indicator with the
 * elapsed time (updated by animation frame, not React state), pause and stop.
 */
import { useRef, useSyncExternalStore } from 'react';
import type { RecorderController } from '../../app/recorder.ts';
import { formatDuration } from '../../app/recorder.ts';
import { useFrame } from '../raf.ts';

export function RecIndicator({ recorder, onOpen }: { recorder: RecorderController; onOpen: () => void }) {
  const st = useSyncExternalStore(recorder.subscribe, recorder.getStatus);
  const time = useRef<HTMLSpanElement>(null);
  useFrame(() => {
    const s = recorder.getStatus();
    if (time.current) time.current.textContent = formatDuration(s.sampleRate ? s.frames / s.sampleRate : 0).replace(/\.\d$/, '');
  });
  const active = st.state === 'recording' || st.state === 'paused' || st.state === 'stopping';
  if (!active)
    return (
      <button type="button" className="rec-btn small" onClick={() => void recorder.start()} disabled={st.state === 'starting'} data-testid="rec-quick" title="Record now (Shift+R). What is recorded is set in Audio › Recordings.">
        ● Rec
      </button>
    );
  return (
    <span className={`rec-live${st.state === 'paused' ? ' paused' : ''}`} data-testid="rec-indicator" role="status" aria-live="polite">
      <button type="button" className="rec-dot" onClick={onOpen} title={`Recording ${st.name}: open Recordings`} aria-label="Recording: open Recordings">
        {st.state === 'paused' ? '❚❚' : '●'}
      </button>
      <span ref={time} className="num">
        0:00
      </span>
      <button type="button" className="icon" onClick={() => recorder.pause(st.state !== 'paused')} aria-label={st.state === 'paused' ? 'Resume recording' : 'Pause recording'} data-testid="rec-quick-pause">
        {st.state === 'paused' ? '▶' : '❚❚'}
      </button>
      <button type="button" className="icon" onClick={() => void recorder.stop()} aria-label="Stop recording" data-testid="rec-quick-stop">
        ■
      </button>
    </span>
  );
}
