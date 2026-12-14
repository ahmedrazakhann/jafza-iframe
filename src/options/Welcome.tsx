// The first run: the welcome page, opened when the extension is installed. It opens the panel; the model comes from the
// backend after sign-in, so there is nothing to set up here.
import { useEffect, useRef } from 'react';
import { DEFAULT_SETTINGS, settingsStorage } from '@src/store/settings';
import { Button } from '@src/ui/components';
import { useStorage } from '@src/ui/hooks';
import { setLanguage, t, useLanguage } from '@src/ui/i18n';
import { applyTheme } from '@src/ui/theme';
import { Logo } from '@src/ui/icons';

const PANEL_PATH = 'sidepanel.html';

export function Welcome() {
  useLanguage();
  const settings = useStorage(settingsStorage, DEFAULT_SETTINGS);
  const tabId = useRef<number | undefined>();
  useEffect(() => void setLanguage(settings.uiLanguage), [settings.uiLanguage]);
  useEffect(() => applyTheme(settings.theme), [settings.theme]);
  useEffect(() => {
    void chrome.tabs.getCurrent().then(tab => (tabId.current = tab?.id));
  }, []);

  const finish = () => {
    // The panel opens on this tab inside the click: sidePanel.open needs the user's gesture.
    const id = tabId.current;
    if (id !== undefined) {
      void chrome.sidePanel.setOptions({ tabId: id, path: PANEL_PATH, enabled: true });
      chrome.sidePanel.open({ tabId: id }).catch(() => undefined);
    }
    void settingsStorage.set(s => ({ ...s, onboarded: true }));
  };

  return (
    <div className="nb-wave min-h-full">
      <div className="mx-auto flex min-h-full max-w-2xl flex-col gap-6 p-6 sm:pt-12">
        <Logo height={30} className="self-start" />
        <h1 className="font-serif text-[28px] font-normal leading-tight">{t('welcome.title')}</h1>
        <p className="text-[15px] leading-relaxed">{t('welcome.intro')}</p>
        <Button variant="primary" className="self-end" onClick={finish}>
          {t('welcome.finish')}
        </Button>
      </div>
    </div>
  );
}
