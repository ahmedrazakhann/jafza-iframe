import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { capabilityOf, DEFAULT_SETTINGS, providersStorage, settingsStorage } from '@src/store/settings';
import type { ProviderConfig } from '@src/store/settings';
import { makePair } from '@src/llm/profiles';
import { useStorage } from '@src/ui/hooks';
import { setLanguage, t, useLanguage } from '@src/ui/i18n';
import { applyTheme } from '@src/ui/theme';
import { PanelClient, panelTabId } from './client';
import { pickModel } from './Composer';
import type { ModelChoice } from './Composer';
import { INITIAL, isActive, reduce } from './state';
import { Transcript } from './Transcript';
import { Cards } from './Cards';
import { RunBar } from './RunControls';
import type { MessageKey } from '@src/ui/i18n';
import en from '@src/ui/locales/en.json';
import { installTestHook } from './test-hook';
import { LogoMark, NewChatIcon } from '@src/ui/icons';
import type { User } from './auth';
import { alertLine, playAlert } from './attention';

// Kept for reference, not deleted: the Fill form / Payloads UI used to live in this page directly,
// built from these. It now lives in fill-form-widget/, iframed below.
// import { CheckIcon, CopyIcon, SpinnerIcon, UploadIcon } from '@src/ui/icons';
// import { composeRunText } from './forms';
// import type { FormPayload } from './forms';
// import { InstructionPicker, PanelTabs, PayloadsTab, useForms } from './FormsTab';
// import type { PanelTab } from './FormsTab';
// import { detailsFromUpload } from './extract-details';
// import { ExtractProgress } from './ExtractProgress';

const NO_PROVIDERS: ProviderConfig[] = [];
// const DETAILS_KEY = 'nb_form_details_text';
// const INSTRUCTION_KEY = 'nb_form_instruction_id';
//
// function readInstructionId(): number | null {
//   const id = Number(localStorage.getItem(INSTRUCTION_KEY));
//   return id > 0 ? id : null;
// }

// The Fill form / Payloads UI: a plain static page (fill-form-widget/) with no chrome.* access,
// iframed directly. It reports the text to run over postMessage; see the listener below.
const FILL_FORM_URL = import.meta.env.WXT_FILL_FORM_URL || 'http://127.0.0.1:5501';
const FILL_FORM_ORIGIN = (() => {
  try {
    return new URL(FILL_FORM_URL).origin;
  } catch {
    return null;
  }
})();

export function App({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  useLanguage();
  const settings = useStorage(settingsStorage, DEFAULT_SETTINGS);
  const providers = useStorage(providersStorage, NO_PROVIDERS);
  const providersRead = useSyncExternalStore(providersStorage.subscribe, () => providersStorage.getSnapshot() !== null);
  const [client, setClient] = useState<PanelClient | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const [runText, setRunText] = useState('');
  const fillFormRef = useRef<HTMLIFrameElement>(null);
  // Kept for reference, not deleted: state for the old in-page Fill form / Payloads UI.
  // const [details, setDetails] = useState(() => localStorage.getItem(DETAILS_KEY) ?? '');
  // const [detailsError, setDetailsError] = useState('');
  // const [extracting, setExtracting] = useState(false);
  // const [uploaded, setUploaded] = useState(0);
  // const [extractDone, setExtractDone] = useState(false);
  // const [copied, setCopied] = useState(false);
  // const [dragging, setDragging] = useState(false);
  // const fileInputRef = useRef<HTMLInputElement>(null);
  // const extractAbort = useRef<AbortController | null>(null);
  // const forms = useForms();
  // const [tab, setTab] = useState<PanelTab>('fill');
  // const [instructionId, setInstructionId] = useState<number | null>(readInstructionId);

  useEffect(() => void setLanguage(settings.uiLanguage), [settings.uiLanguage]);
  useEffect(() => applyTheme(settings.theme), [settings.theme]);

  useEffect(() => {
    let created: PanelClient | null = null;
    panelTabId()
      .then(tabId => {
        installTestHook(tabId);
        created = new PanelClient(tabId);
        created.onEvent(dispatch);
        created.subscribe();
        setClient(created);
      })
      .catch(error => setFailure(String(error)));
    return () => created?.close();
  }, []);

  // The fill-form-widget/ iframe posts the text to run (instruction + details, already combined)
  // every time either changes; it has no other way to reach this page.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (FILL_FORM_ORIGIN && event.origin !== FILL_FORM_ORIGIN) return;
      const data = event.data as { __nbFillForm?: boolean; runText?: unknown } | undefined;
      if (!data?.__nbFillForm) return;
      setRunText(typeof data.runText === 'string' ? data.runText : '');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const models: ModelChoice[] = useMemo(
    () =>
      providers.flatMap(p =>
        p.models
          .filter(m => !m.noToolCalling)
          .map(m => {
            const ref = { providerId: p.id, model: m.name };
            return { ref, label: `${m.name} · ${p.name}`, name: m.name, capability: capabilityOf(providers, ref) };
          }),
      ),
    [providers],
  );
  const model = pickModel(models, settings.defaultModel);
  const active = isActive(state.status);
  // Only the current run is shown, without the prompt the panel sent: earlier chat history and the user message stay hidden.
  const lastUser = state.entries.map(e => e.kind).lastIndexOf('user');
  const runEntries = state.entries.slice(lastUser + 1);
  const waiting = state.prompts[0];

  const waitingId = waiting?.id;

  // The agent waits for the operator while a prompt is open. The sound plays once, in full.
  useEffect(() => {
    if (!waitingId) return;
    playAlert();
  }, [waitingId]);

  // Kept for reference, not deleted: the old in-page Fill form / Payloads UI's handlers.
  // const instruction =
  //   forms.state.status === 'ready' ? (forms.state.instructions.find(item => item.id === instructionId) ?? null) : null;
  // const chooseInstruction = (id: number | null) => {
  //   setInstructionId(id);
  //   localStorage.setItem(INSTRUCTION_KEY, String(id ?? ''));
  // };
  //
  // const saveDetails = (text: string) => {
  //   setDetails(text);
  //   setDetailsError('');
  //   localStorage.setItem(DETAILS_KEY, text);
  // };
  //
  // const copyDetails = async () => {
  //   await navigator.clipboard.writeText(details);
  //   setCopied(true);
  //   setTimeout(() => setCopied(false), 1500);
  // };
  //
  // const loadPayload = (row: FormPayload) => {
  //   saveDetails(row.payloadSchema);
  //   setTab('fill');
  // };
  //
  // const onUploadFiles = async (list: FileList | null) => {
  //   const files = list ? [...list] : [];
  //   if (!files.length || extracting) return;
  //   setExtracting(true);
  //   setUploaded(0);
  //   setDetailsError('');
  //   const abort = new AbortController();
  //   extractAbort.current = abort;
  //   const result = await detailsFromUpload(files, abort.signal, setUploaded);
  //   extractAbort.current = null;
  //   if (result.ok) {
  //     // Let the bar fill to 100% before the details appear.
  //     setExtractDone(true);
  //     await new Promise(resolve => setTimeout(resolve, 600));
  //     setExtractDone(false);
  //   }
  //   setExtracting(false);
  //   if (fileInputRef.current) fileInputRef.current.value = '';
  //   if (!result.ok) {
  //     if (!result.canceled) setDetailsError(result.error);
  //     return;
  //   }
  //   saveDetails(result.details);
  // };

  // Clears the details (in the iframe) and starts a fresh conversation, so the transcript of the
  // last run goes away.
  const newSession = () => {
    if (!client || active) return;
    fillFormRef.current?.contentWindow?.postMessage({ __nbFillForm: true, command: 'clear' }, FILL_FORM_ORIGIN ?? '*');
    client.send({ type: 'new-chat', tabId: client.tabId });
  };
  // Kept for reference, not deleted: the old newSession guarded on `extracting` too, and cleared
  // `details`/`tab` state directly instead of posting a `clear` command into the iframe.
  // const newSession = () => {
  //   if (!client || active || extracting) return;
  //   saveDetails('');
  //   setTab('fill');
  //   client.send({ type: 'new-chat', tabId: client.tabId });
  // };

  const runAgent = () => {
    if (!client || !model || active || !runText.trim()) return;
    const pair = makePair(model, settings.reasoning, capabilityOf(providers, model));
    client.send({
      type: 'send',
      tabId: client.tabId,
      conversationId: null,
      text: runText.trim(),
      attachments: [],
      context: [],
      mode: settings.defaultMode,
      model: pair.model,
      reasoning: pair.reasoning,
    });
  };
  // Kept for reference, not deleted: the old runAgent read `details`/`instruction` from this
  // page's own state and composed the run text itself via `composeRunText`.
  // const runAgent = () => {
  //   if (!client || !model || active) return;
  //   if (!details.trim()) {
  //     setDetailsError('Paste your details first.');
  //     return;
  //   }
  //   const pair = makePair(model, settings.reasoning, capabilityOf(providers, model));
  //   client.send({
  //     type: 'send',
  //     tabId: client.tabId,
  //     conversationId: null,
  //     text: composeRunText(instruction, details.trim()),
  //     attachments: [],
  //     context: [],
  //     mode: settings.defaultMode,
  //     model: pair.model,
  //     reasoning: pair.reasoning,
  //   });
  // };

  if (failure) return <p className="p-4 text-sm text-red-700 dark:text-red-300">{failure}</p>;
  const noModel = providersRead && !models.length;

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <header className="flex items-center gap-2 border-b border-nb-border/60 px-3 py-2">
        <LogoMark size={20} />
        <div className="min-w-0 flex-1">
          <h1 className="text-sm font-semibold text-nb-fg">Form filling agent</h1>
          <p className="truncate text-xs text-nb-muted" title={user.email}>
            {user.fullName || user.email}
          </p>
        </div>
        {/* <span className="text-xs text-nb-muted" role="status" aria-live="polite">
          {t(`status.${state.status}`)}
        </span> */}
        <button
          type="button"
          title="New session"
          aria-label="New session"
          disabled={!client || active}
          onClick={newSession}
          className="flex rounded-lg p-1.5 text-nb-muted transition-colors hover:bg-nb-surface hover:text-nb-fg disabled:opacity-40">
          <NewChatIcon size={16} />
        </button>
        <button type="button" className="text-xs text-nb-muted underline hover:text-nb-fg" onClick={onSignOut}>
          {t('auth.signOut')}
        </button>
      </header>
      {waiting ? (
        <div
          role="alert"
          className="flex items-center gap-2.5 bg-amber-400 px-3 py-2.5 text-sm font-semibold text-black">
          <span aria-hidden className="size-2.5 shrink-0 animate-pulse rounded-full bg-black" />
          <span className="min-w-0 flex-1">{alertLine(waiting.kind)}</span>
          <span className="shrink-0 text-xs font-medium">Agent paused</span>
        </div>
      ) : null}
      {/*
      Kept for reference, not deleted: the old in-page Fill form / Payloads UI (PanelTabs,
      PayloadsTab, the details box with drag-and-drop extraction, InstructionPicker). It now lives
      in fill-form-widget/, iframed below.

      <PanelTabs
        tab={tab}
        onTab={setTab}
        payloadCount={forms.state.status === 'ready' ? forms.state.payloads.length : 0}
      />
      {tab === 'payloads' ? (
        <PayloadsTab forms={forms} onUse={loadPayload} />
      ) : (
        <div role="tabpanel" id="nb-panel-fill" aria-labelledby="nb-tab-fill" className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto scroll-smooth p-3">
            <div className="flex min-h-full shrink-0 flex-col gap-2.5">
              <section
                className="relative flex min-h-0 flex-1 flex-col gap-2 rounded-2xl border border-nb-border/70 bg-nb-surface/40 p-3 shadow-sm"
                onDragOver={e => {
                  e.preventDefault();
                  if (!extracting && e.dataTransfer.types.includes('Files')) setDragging(true);
                }}
                onDragLeave={e => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
                }}
                onDrop={e => {
                  e.preventDefault();
                  setDragging(false);
                  void onUploadFiles(e.dataTransfer.files);
                }}>
                {dragging ? (
                  <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-nb-accent bg-nb-bg/90 text-sm font-semibold text-nb-accent">
                    <UploadIcon size={20} />
                    Drop files to extract
                  </div>
                ) : null}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    <label htmlFor="nb-details" className="mr-1 text-sm font-semibold text-nb-fg">
                      My details
                    </label>
                    <button
                      type="button"
                      title={copied ? 'Copied' : 'Copy details'}
                      aria-label="Copy details"
                      disabled={!details.trim()}
                      onClick={() => void copyDetails()}
                      className="flex rounded-md p-1 text-nb-muted transition-colors hover:bg-nb-bg hover:text-nb-fg disabled:opacity-40">
                      {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                    </button>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".json,.xml,.txt,.csv,.pdf,image/*,application/pdf,application/json,text/xml,text/plain,text/csv"
                    className="sr-only"
                    onChange={e => void onUploadFiles(e.target.files)}
                  />
                  <button
                    type="button"
                    title="Optional: build the details from PDFs, images or text files (up to 4 MB each)"
                    onClick={() => (extracting ? extractAbort.current?.abort() : fileInputRef.current?.click())}
                    className="flex items-center gap-1.5 rounded-lg border border-nb-border bg-nb-bg px-2.5 py-1 text-xs font-medium text-nb-fg transition-colors hover:border-nb-accent">
                    {extracting ? <SpinnerIcon size={14} className="animate-spin" /> : <UploadIcon size={14} />}
                    {extracting ? 'Extracting… Cancel' : 'Extract from files'}
                  </button>
                </div>
                {extracting ? <ExtractProgress uploaded={uploaded} done={extractDone} /> : null}
                <textarea
                  id="nb-details"
                  spellCheck={false}
                  placeholder="Paste your details as JSON or XML, or extract them from files."
                  value={details}
                  disabled={extracting}
                  onChange={e => saveDetails(e.target.value)}
                  className="min-h-[96px] flex-1 resize-none rounded-xl border border-nb-border bg-nb-bg p-3 font-mono text-xs leading-relaxed text-nb-fg outline-none focus:border-nb-accent disabled:opacity-60"
                />
                {detailsError ? (
                  <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300" role="alert">
                    {detailsError}
                  </p>
                ) : null}
              </section>

              <section className="flex shrink-0 flex-col gap-2 rounded-2xl border border-nb-border/70 bg-nb-surface/40 p-3 shadow-sm">
                <InstructionPicker forms={forms} value={instructionId} onChange={chooseInstruction} />
              </section>
            </div>
          </div>
        </div>
      )}
      */}
      <div className="flex min-h-0 flex-1 flex-col">
        <iframe ref={fillFormRef} title="Fill form" src={FILL_FORM_URL} className="min-h-0 flex-1 border-0 bg-nb-bg" />
        <div className="flex shrink-0 flex-col gap-2.5 overflow-y-auto p-3">
          <section className="flex shrink-0 flex-col gap-2 rounded-2xl border border-nb-border/70 bg-nb-surface/40 p-3 shadow-sm">
            {noModel ? (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                {t('composer.needModel')}{' '}
                <button
                  type="button"
                  className="underline"
                  onClick={() => void chrome.tabs.create({ url: chrome.runtime.getURL('/options.html#providers') })}>
                  {t('composer.setUpModel')}
                </button>
              </p>
            ) : null}
            {active ? (
              <button
                type="button"
                className="flex items-center justify-center gap-2 rounded-xl border border-nb-border bg-nb-bg px-3 py-2.5 text-sm font-semibold text-nb-fg"
                onClick={() =>
                  state.conversationId && client?.send({ type: 'stop', conversationId: state.conversationId })
                }>
                Stop
              </button>
            ) : (
              <button
                type="button"
                disabled={!client || !model || !runText.trim()}
                className="flex items-center justify-center gap-2 rounded-xl bg-nb-accent px-3 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90 disabled:opacity-40"
                onClick={() => void runAgent()}>
                Run agent to fill form
              </button>
            )}
            {state.error ? (
              <p className="text-xs text-red-700 dark:text-red-300">
                {state.error in en ? t(state.error as MessageKey) : state.error}
              </p>
            ) : null}
          </section>

          {runEntries.length || state.streaming ? (
            <div className="flex max-h-80 shrink-0 flex-col">
              <Transcript
                entries={runEntries}
                streaming={state.streaming}
                live={
                  state.status === 'running' || state.status === 'awaiting_user'
                    ? { startedAt: state.startedAt, waiting: state.status === 'awaiting_user' }
                    : undefined
                }
              />
            </div>
          ) : null}
        </div>
      </div>
      <Cards
        prompts={state.prompts}
        answer={(promptId, answer) => client?.send({ type: 'answer', promptId, answer })}
      />
      {/* Continue after the turn limit, Resume after the worker restarted. */}
      <RunBar
        status={state.status}
        onContinue={() =>
          state.conversationId && client?.send({ type: 'continue', conversationId: state.conversationId })
        }
        onResume={() => state.conversationId && client?.send({ type: 'resume', conversationId: state.conversationId })}
      />
    </div>
  );
}
