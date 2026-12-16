// The form-fill panel's second tab (Payloads) and the agent-instruction dropdown above the details box. Text from the
// backend is only ever rendered as text nodes.
import { useCallback, useEffect, useState } from 'react';
import { t } from '@src/ui/i18n';
import { Button, Input, Select } from '@src/ui/components';
import { RestartIcon, SpinnerIcon } from '@src/ui/icons';
import { LOADING, loadForms } from './forms';
import type { FormPayload, FormsState } from './forms';

export type PanelTab = 'fill' | 'payloads';

/** The backend's payloads and agent instructions, loaded when the panel opens. */
export function useForms() {
  const [state, setState] = useState<FormsState>(LOADING);
  const load = useCallback(() => {
    setState(state => ({ ...state, status: 'loading' }));
    void loadForms().then(setState);
  }, []);
  useEffect(() => {
    load();
    // The registry page saves new payloads into storage; show them without a refresh.
    const reload = () => void loadForms().then(setState);
    chrome.storage.onChanged.addListener(reload);
    return () => chrome.storage.onChanged.removeListener(reload);
  }, [load]);
  return { state, load };
}

export type Forms = ReturnType<typeof useForms>;

/** The two tabs under the header. */
export function PanelTabs({
  tab,
  onTab,
  payloadCount,
}: {
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  payloadCount: number;
}) {
  const items: Array<{ id: PanelTab; label: string; count?: number }> = [
    { id: 'fill', label: t('forms.tabFill') },
    { id: 'payloads', label: t('forms.tabPayloads'), count: payloadCount },
  ];
  return (
    <div role="tablist" className="flex gap-1 border-b border-nb-border/60 px-3">
      {items.map(item => (
        <button
          key={item.id}
          type="button"
          role="tab"
          id={`nb-tab-${item.id}`}
          aria-selected={tab === item.id}
          aria-controls={`nb-panel-${item.id}`}
          onClick={() => onTab(item.id)}
          className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-nb-accent ${tab === item.id ? 'border-nb-accent text-nb-fg' : 'border-transparent text-nb-muted hover:text-nb-fg'}`}>
          {item.label}
          {item.count ? (
            <span className="rounded-full bg-nb-surface px-1.5 text-xs font-normal text-nb-muted">{item.count}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** The payloads as a table: name and kind, the page's URL pattern, and a Use button. A search box narrows it. */
function PayloadTable({ payloads, onUse }: { payloads: FormPayload[]; onUse: (payload: FormPayload) => void }) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const shown = payloads.filter(payload => `${payload.name} ${payload.urlPattern}`.toLowerCase().includes(needle));
  return (
    <>
      <Input
        type="search"
        aria-label={t('forms.search')}
        placeholder={t('forms.search')}
        value={query}
        onChange={event => setQuery(event.target.value)}
        className="w-full"
      />
      {shown.length ? (
        <div className="overflow-hidden rounded-xl border border-nb-border bg-nb-bg">
          <table className="w-full table-fixed border-collapse text-left text-sm">
            <thead className="border-b border-nb-border bg-nb-surface text-xs text-nb-muted">
              <tr>
                <th scope="col" className="w-[35%] px-3 py-2">
                  {t('forms.colName')}
                </th>
                <th scope="col" className="w-2/5 px-3 py-2">
                  {t('forms.colUrl')}
                </th>
                <th scope="col" className="w-1/4 px-3 py-2">
                  <span className="sr-only">{t('forms.use')}</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-nb-border">
              {shown.map(payload => (
                <tr key={payload.id}>
                  <td className="break-words p-3">
                    <p className="font-medium text-nb-fg">{payload.name}</p>
                  </td>
                  <td className="break-all p-3 font-mono text-xs text-nb-muted">{payload.urlPattern}</td>
                  <td className="p-3 text-right">
                    <Button
                      variant="primary"
                      className="px-3 py-1.5 text-xs"
                      aria-label={`${t('forms.use')} ${payload.name}`}
                      onClick={() => onUse(payload)}>
                      {t('forms.use')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="py-6 text-center text-sm text-nb-muted">{t('forms.noMatch')}</p>
      )}
    </>
  );
}

/** The Payloads tab: the backend's form payloads. "Use" loads one into the details box. */
export function PayloadsTab({ forms, onUse }: { forms: Forms; onUse: (payload: FormPayload) => void }) {
  const { state } = forms;
  return (
    <section
      role="tabpanel"
      id="nb-panel-payloads"
      aria-labelledby="nb-tab-payloads"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-nb-fg">{t('forms.payloadsTitle')}</h2>
          <p className="text-xs text-nb-muted">{t('forms.payloadsHint')}</p>
        </div>
        <button
          type="button"
          aria-label={t('forms.refresh')}
          title={t('forms.refresh')}
          disabled={state.status === 'loading'}
          onClick={forms.load}
          className="rounded-lg p-1.5 text-nb-muted hover:bg-nb-surface hover:text-nb-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-nb-accent disabled:opacity-40">
          <RestartIcon size={16} className={state.status === 'loading' ? 'animate-spin' : ''} />
        </button>
      </div>

      {state.status === 'loading' ? (
        <p className="flex items-center gap-2 text-xs text-nb-muted">
          <SpinnerIcon size={14} className="animate-spin" />
          {t('forms.loading')}
        </p>
      ) : null}

      {state.status === 'ready' && !state.payloads.length ? (
        <p className="text-sm text-nb-muted">{t('forms.empty')}</p>
      ) : null}

      {state.status === 'ready' && state.payloads.length ? (
        <PayloadTable payloads={state.payloads} onUse={onUse} />
      ) : null}
    </section>
  );
}

/** Which form payload (JSON structure) extract + fill should use. */
export function PayloadPicker({
  forms,
  value,
  onChange,
}: {
  forms: Forms;
  value: number | null;
  onChange: (id: number | null) => void;
}) {
  const { state } = forms;
  if (state.status === 'loading') return null;
  const chosen = state.payloads.find(item => item.id === value);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="nb-payload" className="text-xs font-semibold uppercase tracking-wide text-nb-muted">
        Form payload
      </label>
      <Select
        id="nb-payload"
        aria-label="Form payload"
        className="w-full rounded-xl py-2 text-sm shadow-sm"
        value={chosen ? String(chosen.id) : ''}
        disabled={!state.payloads.length}
        onChange={event => onChange(event.target.value ? Number(event.target.value) : null)}>
        <option value="">
          {state.payloads.length ? 'Optional: similar form example…' : 'No form payloads yet'}
        </option>
        {state.payloads.map(item => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** The dropdown above the details box: the agent instruction to send with them, or none. */
export function InstructionPicker({
  forms,
  value,
  onChange,
}: {
  forms: Forms;
  value: number | null;
  onChange: (id: number | null) => void;
}) {
  const { state } = forms;
  if (state.status === 'loading') return null;
  const chosen = state.instructions.find(item => item.id === value);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="nb-instruction" className="text-xs font-semibold uppercase tracking-wide text-nb-muted">
        {t('forms.instructions')}
      </label>
      <Select
        id="nb-instruction"
        aria-label={t('forms.instructions')}
        className="w-full rounded-xl py-2 text-sm shadow-sm"
        value={chosen ? String(chosen.id) : ''}
        disabled={!state.instructions.length}
        onChange={event => onChange(event.target.value ? Number(event.target.value) : null)}>
        <option value="">{state.instructions.length ? t('forms.noInstruction') : t('forms.noInstructions')}</option>
        {state.instructions.map(item => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </Select>
    </div>
  );
}
