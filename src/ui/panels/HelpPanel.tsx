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
      </ul>
      <h2>Keys</h2>
      <ul>
        <li><b>Esc</b> panic (instant silence) · <b>Ctrl+Z</b> undo · <b>Ctrl+Shift+Z / Ctrl+Y</b> redo</li>
        <li>With a card focused: <b>Delete</b> remove · <b>Ctrl+D</b> duplicate · <b>B</b> bypass · <b>Alt+←/→</b> move</li>
      </ul>
      <p className="dim">Your workspace is saved in this browser automatically. Export saves a file you can import later.</p>
    </aside>
  );
}
