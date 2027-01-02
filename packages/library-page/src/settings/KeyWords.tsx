/** What the settings say of the keys a person enters: beside each key field, and once under the sources. */
import type { KeyStorageView } from '@openartifactsai/protocol';
import type { ReactNode } from 'react';
import { keyKeptWords, keyStoreTrouble, sentences } from './logic/key-storage.ts';
import { SettingsNote, SettingsRow } from './primitives.tsx';
import { useSettings } from './shared.tsx';

/** A key field's hint: where the key goes and how to give it, then the advice every such field has. */
export function KeyHint({ children }: { children: ReactNode }) {
  const { t } = useSettings();
  return (
    <>
      {children}
      <span className="oa-set-hint-more" data-key-advice="">
        {t('keyOwnHint')}
      </span>
    </>
  );
}

/** Where this computer keeps the keys of the sources above, and what is wrong with its key store when something is. */
export function KeysKept({ keys }: { keys: KeyStorageView | undefined }) {
  const { t } = useSettings();
  const trouble = keyStoreTrouble(keys);
  return (
    <SettingsRow
      data-keys-kept={keys?.storage ?? 'file'}
      data-keys-trouble={trouble?.state}
      label={t('keysKept')}
      hint={sentences(t(keyKeptWords(keys)), trouble?.state === 'none' ? t('keysNoStore', { problem: trouble.problem }) : '')}
      detail={trouble?.state === 'failed' && <SettingsNote tone="warning">{t('keysStoreProblem', { problem: trouble.problem })}</SettingsNote>}
    />
  );
}
