'use client';

import { problemMessageKey, useUnlockProfile, type Profile } from '@netboxplus/core';
import { Button } from '@netboxplus/ui';
import * as Dialog from '@radix-ui/react-dialog';
import { useState } from 'react';
import { FormAlert, TextField } from '../components/form';
import { useLocale } from '../i18n/translator';
import { pinLength } from './profile-pin';

/**
 * Asks for a locked profile's PIN before it is chosen. The right PIN opens the profile for this session (the gateway
 * renews it, the session is asked again) and `onOpened` chooses it; a wrong one says so, five lock the profile a while.
 */
export function ProfilePinPrompt({
  profile,
  onOpened,
  onClose,
}: Readonly<{ profile: Profile; onOpened: () => void; onClose: () => void }>) {
  const { t } = useLocale();
  const unlock = useUnlockProfile();
  const [pin, setPin] = useState('');

  const submit = async () => {
    try {
      await unlock.mutateAsync({ id: profile.id, pin });
      onOpened();
    } catch {
      setPin('');
    }
  };

  const problem = unlock.error ? t(problemMessageKey(unlock.error)) : undefined;

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/75" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 flex-col gap-5 rounded-lg bg-surface p-6 shadow-xl sm:p-8">
          <Dialog.Title className="font-display text-2xl font-bold text-ink-strong">
            {t('profiles.pin.enterTitle').replace('{name}', profile.name)}
          </Dialog.Title>
          <Dialog.Description className="text-ink-muted">{t('profiles.pin.enterBody')}</Dialog.Description>
          <form
            noValidate
            className="flex flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {problem && <FormAlert tone="error">{problem}</FormAlert>}
            <TextField
              label={t('profiles.pin.label')}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={pinLength}
              value={pin}
              onChange={(event) => {
                setPin(event.target.value.replace(/\D/g, '').slice(0, pinLength));
              }}
            />
            <div className="flex flex-wrap justify-end gap-3">
              <Dialog.Close asChild>
                <Button variant="ghost">{t('profiles.cancel')}</Button>
              </Dialog.Close>
              <Button type="submit" disabled={pin.length !== pinLength || unlock.isPending}>
                {unlock.isPending ? t('auth.working') : t('profiles.pin.open')}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
