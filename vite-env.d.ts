/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set only for unattended development runs (fixtures/autorun.mjs). */
  readonly WXT_AUTORUN_URL?: string;
  /** The PostHog project key and host; a production build with both sends analytics there. */
  readonly VITE_POSTHOG_API_KEY?: string;
  readonly VITE_POSTHOG_HOST?: string;
  /** The backend URL: .env.local (pnpm dev, pnpm build) or .env.dev (pnpm build:dev). */
  readonly WXT_BACKEND_URL?: string;
  /** The Fill form / Payloads widget (fill-form-widget/), iframed by the side panel directly —
   * a plain static page with no chrome.* access, deployed and updated on its own. */
  readonly WXT_FILL_FORM_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
