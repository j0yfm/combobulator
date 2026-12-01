/**
 * Browser storage helpers. The pre-M5 session autosave (prefs 'session.current')
 * is read once by LibraryController.init and moved into the patch library.
 */

/** Ask the browser not to evict our data (best effort, no prompt in Chromium). */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
