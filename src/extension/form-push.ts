// Dev-only: the local registry page (http://localhost:9000) has a "Send to ext" button that sends one form's details
// here. The row is saved in chrome.storage.local, where the side panel's Payloads tab reads it.
const PAYLOADS_KEY = 'nb_form_payloads'; // the same key as src/side-panel/forms.ts

interface PushedRow {
  id: number;
  name: string;
  urlPattern: string;
  payloadSchema: string;
}

export function listenForFormPushes(): void {
  chrome.runtime.onMessageExternal.addListener((message: { type?: string; row?: PushedRow }, _sender, reply) => {
    if (message?.type !== 'PUSH_DETAILS' || !message.row) return;
    const { id, name, urlPattern, payloadSchema } = message.row;
    const payload = { id, name, urlPattern, payloadSchema };
    void chrome.storage.local.get(PAYLOADS_KEY).then(
      async stored => {
        const saved = Array.isArray(stored[PAYLOADS_KEY]) ? (stored[PAYLOADS_KEY] as Array<{ id: number }>) : [];
        await chrome.storage.local.set({ [PAYLOADS_KEY]: [...saved.filter(p => p.id !== id), payload] });
        reply({ ok: true });
      },
      error => reply({ ok: false, error: String(error) }),
    );
    return true;
  });
}
