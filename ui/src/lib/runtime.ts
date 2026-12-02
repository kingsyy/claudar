/** Whether the UI is running inside the Tauri desktop shell rather than a plain web browser. */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}
