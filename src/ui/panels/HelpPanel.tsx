import { APP_VERSION } from '../../core/patch/document.ts';

export function HelpPanel({ onClose }: { onClose: () => void }) {
  return (
    <aside className="help" role="dialog" aria-label="Help and shortcuts">
      <button type="button" className="icon close" aria-label="Close help" onClick={onClose}>
        ×
      </button>
      <h2>Working in the lab</h2>
      <ul>
        <li><b>+</b> between cards inserts a module at that position.</li>
        <li><b>Connect:</b> drag from a port to another port, or click a port and then click the target. Valid targets glow.</li>
        <li><b>Disconnect:</b> click a wire, then its ×, or press Delete. Also available in the Connections list.</li>
        <li><b>Auto-route</b> on: modules connect left to right; your manual connections are kept alongside. Removing an automatic connection switches to manual routing.</li>
        <li><b>Reorder:</b> drag a card by its ⠿ grip onto a + slot, use ◂ ▸, or Alt+←/→ with the card focused.</li>
        <li><b>Faders:</b> drag (Shift = fine), wheel, arrow keys, double-click to reset, Enter to type a value.</li>
        <li><b>Gen:</b> click a component tile to edit it; double-click a tile to switch it on or off.</li>
        <li><b>Band:</b> drag across its spectrum to move the band (up/down sets its gain). <b>Viz:</b> pick a display tab; Freeze holds it; collapse the card to stop the analysis.</li>
      </ul>
      <h2>Modulation</h2>
      <ul>
        <li><b>Modulators</b> (Agitation, Control, Peak) have a <b>◎</b> handle. Drag it onto any control to modulate it, or click it and then click controls on any card; press <b>Done</b> when finished.</li>
        <li>Every destination gets its <b>own instance</b>: one Agitation on five controls moves them five different ways. The modulator’s own settings (rate, depth…) are shared.</li>
        <li>A modulated control shows a band: the <b>white tick</b> is your setting, the <b>shaded band</b> the range modulation can reach, the <b>glowing dot</b> the live value. Click <b>◈</b> to edit its connections (amount, polarity, invert, mapping, curve, offset, clip range, smoothing, phase, rate ×).</li>
        <li>Hover a modulator to see its lines; <b>Show all modulation</b> draws every line. A modulator’s card lists its destinations.</li>
        <li>Modulators can modulate other modulators. Loops are refused with an explanation.</li>
        <li><b>Agitation</b>: never-repeating movement; the scope shows the source (white) and each destination’s own trail. Set a <b>Seed</b> to make it reproducible and <b>Restart</b> to replay.</li>
        <li><b>Control</b>: one big Macro fader; shape it with Mapping, Scaling, Min/Max, Polarity and Offset, then scale each destination on its connection.</li>
        <li><b>Peak</b>: an envelope fired by its Trigger button, by sound (wire any audio output into its <b>Trig</b> input; set Sensitivity), by another module’s events (Play’s loop wraps), by any modulator through <b>Trig in</b>, or by its clock.</li>
      </ul>
      <h2>Patches and states</h2>
      <ul>
        <li><b>Patches</b>: every patch stored in this browser. New, open, rename, duplicate, delete (Undo in the notice), history, import <b>.field.json</b> or <b>.field.zip</b>, export with or without the audio files.</li>
        <li>Changes save automatically (top bar: <i>unsaved → saved</i>). <b>Save</b> / Ctrl+S also keeps a version in the patch's history.</li>
        <li><b>States › States &amp; morph</b>: capture the whole patch; click a snapshot to recall it, <b>morph →</b> to glide there. Pick <b>A</b> and <b>B</b> and drag the slider, or press ▶ (once, ping-pong, or wander through all snapshots). Structural differences crossfade at the midpoint.</li>
        <li><b>States › Module</b>: snapshots of one module (export/import as files), 🔒 locks, randomise the module or only ticked parameters.</li>
        <li><b>States › Randomise</b>: intensity, seed (the same seed from the same state repeats a result), which modules take part, modulation. Every randomise is one undo step.</li>
      </ul>
      <h2>Channels</h2>
      <ul>
        <li>The bus has 1–32 discrete channels (no speaker layout assumed). <b>N→M</b> in the top bar opens the Channels panel: width, outputs, how the bus folds onto your outputs (rules or a matrix), labels.</li>
        <li><b>per channel ▸</b> on a card gives channels their own values for some parameters (drag the bars, or use a pattern).</li>
        <li>On a modulation connection, pick the channels it reaches, or make it <b>independent per channel</b> (each channel its own random path).</li>
        <li>The <b>Channels</b> module folds, spreads, rotates and remaps channels inside the patch.</li>
      </ul>
      <h2>Recording</h2>
      <ul>
        <li><b>● Rec</b> (or Shift+R) records at once, starting the audio if needed. Keep playing and editing; pause and stop from the red indicator.</li>
        <li><b>Audio › Recordings</b>: choose what to record (output, the whole bus, or one module), export WAV as 16-bit, 24-bit or 32-bit float at any common rate, or send a recording to <b>Play</b>.</li>
        <li><b>Audio › Audio files</b>: your stored files, what uses them, and relinking for missing ones.</li>
        <li>Recordings are saved in this browser as you go; download the ones you want to keep.</li>
      </ul>
      <h2>Keys</h2>
      <ul>
        <li><b>Space</b> start / stop audio (when no control has focus) · <b>?</b> this help</li>
        <li><b>Esc</b> panic (instant silence; also stops a morph) · <b>Ctrl+S</b> save · <b>Shift+R</b> record / stop · <b>Ctrl+Z</b> undo · <b>Ctrl+Shift+Z / Ctrl+Y</b> redo</li>
        <li>With a card focused: <b>Delete</b> remove · <b>Ctrl+D</b> duplicate · <b>B</b> bypass · <b>Alt+←/→</b> move</li>
        <li>On a fader: <b>←/→</b> step (Shift = fine) · <b>Enter</b> type a value · double-click resets. <b>Tab</b> moves between controls; a port takes <b>Enter</b> to start or finish a connection. In <b>+ Assign</b> mode, <b>Enter</b> on a control assigns it.</li>
      </ul>
      <p className="dim">COMBOBULATOR {APP_VERSION}. Patches are saved in this browser automatically. To move one to another machine, export it with its audio from Patches.</p>
    </aside>
  );
}
