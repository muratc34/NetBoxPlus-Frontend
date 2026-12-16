import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { gatewayUrl, navigation, problem, renderPage, server } from '../test/render';
import { ProfilePicker } from './profile-picker';

const session = {
  userId: '0195f0e0-0000-7000-8000-000000000001',
  email: 'viewer@example.test',
  roles: [],
  permissions: [],
  csrfToken: 'csrf',
  unlockedProfiles: [] as string[],
};
const deniz = {
  id: '0195f0e0-0000-7000-8000-0000000000a1',
  name: 'Deniz',
  maxAgeRating: 'Age18' as const,
  locked: true,
};
const ada = {
  id: '0195f0e0-0000-7000-8000-0000000000a2',
  name: 'Ada',
  maxAgeRating: 'Age7' as const,
  locked: false,
};

/** The gateway as it is for the session: `unlocked` grows when the right PIN opens a profile. */
function signedIn(unlocked: string[] = []) {
  const sent: unknown[] = [];
  server.use(
    http.get(`${gatewayUrl}/session`, () => HttpResponse.json({ ...session, unlockedProfiles: unlocked })),
    http.get(`${gatewayUrl}/auth/profiles`, () => HttpResponse.json([deniz, ada])),
    http.post(`${gatewayUrl}/session/profiles/:id/unlock`, async ({ params, request }) => {
      const body = (await request.json()) as { pin: string };
      sent.push({ id: params.id, ...body });
      if (body.pin !== '2468') {
        return problem(400, 'Profile.PinIncorrect');
      }
      unlocked.push(String(params.id));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return sent;
}

function renderPicker() {
  return renderPage(<ProfilePicker />, 'tr', { withProfiles: true });
}

describe('a profile with a PIN', () => {
  it('asks for the PIN before it is chosen, says when it is wrong, and opens with the right one', async () => {
    const sent = signedIn();
    renderPicker();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Deniz, PIN ile kilitli' }));
    const dialog = await screen.findByRole('dialog', { name: 'Deniz için PIN' });
    expect(navigation.push).not.toHaveBeenCalled();

    await user.type(within(dialog).getByLabelText('PIN'), '1a3x57');
    expect(within(dialog).getByLabelText('PIN')).toHaveValue('1357');
    await user.click(within(dialog).getByRole('button', { name: 'Aç' }));
    expect(await within(dialog).findByText('PIN yanlış.')).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText('PIN'), '2468');
    await user.click(within(dialog).getByRole('button', { name: 'Aç' }));

    await waitFor(() => {
      expect(navigation.push).toHaveBeenCalledWith('/tr');
    });
    expect(document.cookie).toContain(`nbp-profile=${deniz.id}.Age18`);
    expect(sent).toEqual([
      { id: deniz.id, pin: '1357' },
      { id: deniz.id, pin: '2468' },
    ]);
  });

  it('is chosen at once when this session opened it already, like a profile without one', async () => {
    const sent = signedIn([deniz.id]);
    renderPicker();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Deniz, PIN ile kilitli' }));

    expect(navigation.push).toHaveBeenCalledWith('/tr');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it('says a locked out profile has to wait', async () => {
    signedIn();
    server.use(
      http.post(`${gatewayUrl}/session/profiles/:id/unlock`, () => problem(409, 'Profile.PinLocked')),
    );
    renderPicker();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Deniz, PIN ile kilitli' }));
    const dialog = await screen.findByRole('dialog', { name: 'Deniz için PIN' });
    await user.type(within(dialog).getByLabelText('PIN'), '2468');
    await user.click(within(dialog).getByRole('button', { name: 'Aç' }));

    expect(await within(dialog).findByText(/15 dakika sonra tekrar dene/)).toBeInTheDocument();
  });

  it('drops a chosen profile that this session has not opened, and asks again', async () => {
    document.cookie = `nbp-profile=${deniz.id}.Age18; Path=/`;
    navigation.pathname = '/tr';
    signedIn();
    renderPage(<p>home</p>, 'tr', { withProfiles: true });

    await waitFor(() => {
      expect(navigation.replace).toHaveBeenCalledWith('/tr/profiles?next=%2Ftr');
    });
    expect(document.cookie).not.toContain('nbp-profile=');
  });

  it('keeps a chosen profile this session opened', async () => {
    document.cookie = `nbp-profile=${deniz.id}.Age18; Path=/`;
    navigation.pathname = '/tr';
    signedIn([deniz.id]);
    renderPage(<p>home</p>, 'tr', { withProfiles: true });

    expect(await screen.findByText('home')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it('is put on, changed and taken off in the profile’s settings with the account password', async () => {
    signedIn();
    const changes: unknown[] = [];
    server.use(
      http.put(`${gatewayUrl}/auth/profiles/:id/pin`, async ({ params, request }) => {
        const body = (await request.json()) as { password: string; pin: string | null };
        if (body.password !== 'correct horse') {
          return problem(400, 'User.PasswordIncorrect');
        }
        changes.push({ id: params.id, ...body });
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderPicker();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Profilleri yönet' }));
    await user.click(screen.getByRole('button', { name: 'Ada, düzenle' }));
    await user.click(await screen.findByRole('button', { name: 'PIN koy' }));
    const add = await screen.findByRole('dialog', { name: 'Ada için PIN koy' });
    await user.type(within(add).getByLabelText('Yeni PIN'), '12');
    await user.type(within(add).getByLabelText('Mevcut şifre'), 'wrong');
    await user.click(within(add).getByRole('button', { name: 'Kaydet' }));
    expect(await within(add).findByText('PIN 4 rakam olmalı.')).toBeInTheDocument();

    await user.type(within(add).getByLabelText('Yeni PIN'), '34');
    await user.click(within(add).getByRole('button', { name: 'Kaydet' }));
    expect(await within(add).findByText('Şifre hatalı.')).toBeInTheDocument();

    await user.clear(within(add).getByLabelText('Mevcut şifre'));
    await user.type(within(add).getByLabelText('Mevcut şifre'), 'correct horse');
    await user.click(within(add).getByRole('button', { name: 'Kaydet' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Deniz, düzenle' }));
    await user.click(await screen.findByRole('button', { name: "PIN'i değiştir" }));
    const change = await screen.findByRole('dialog', { name: "Deniz için PIN'i değiştir" });
    await user.click(within(change).getByRole('button', { name: "PIN'i kaldır" }));
    expect(within(change).queryByLabelText('Yeni PIN')).not.toBeInTheDocument();
    await user.type(within(change).getByLabelText('Mevcut şifre'), 'correct horse');
    await user.click(within(change).getByRole('button', { name: "PIN'i kaldır" }));

    await waitFor(() => {
      expect(changes).toEqual([
        { id: ada.id, password: 'correct horse', pin: '1234' },
        { id: deniz.id, password: 'correct horse', pin: null },
      ]);
    });
  });
});
