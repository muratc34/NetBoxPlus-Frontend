import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { urls } from '../support/environment';
import { emailsTo, linkTo, waitForEmail, waitForEmailWithHeaders } from '../support/mailpit';

/**
 * One account's security (Phase 10): the alert for a sign-in from a new device, a profile locked with a PIN, the
 * devices it is signed in on, and turning the alert off from the e-mail. The steps build on each other on one page;
 * the other devices are browser contexts of their own.
 */
test.describe.configure({ mode: 'serial' });

const account = {
  email: `e2e-security-${Date.now().toString(36)}@example.test`,
  // Made for the run and never shown; the account is deleted at the end.
  password: randomBytes(18).toString('base64url'),
};

/** What each browser says it is, and the name the account shows for it. */
const devices = {
  chrome: {
    label: 'Chrome · Windows',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
  },
  firefox: {
    label: 'Firefox · Linux',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0',
  },
  safari: {
    label: 'Safari · macOS',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  },
  edge: {
    label: 'Edge · Windows',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36 Edg/146.0.0.0',
  },
};

const alertSubject = /Yeni bir cihazdan giriş yapıldı/;
const pin = '2580';

/** The browser the account was opened in. */
let page: Page;
/** The same kind of browser, signed in separately. */
let sameKind: Page;
let firefox: Page;

async function open(browser: Browser, device: { userAgent: string }): Promise<Page> {
  return (await browser.newContext({ userAgent: device.userAgent })).newPage();
}

/**
 * Posts to one of the gateway's credential endpoints as `from`'s browser, whose cookie jar it shares. These allow ten
 * requests a minute from one address, which the flows before this one also spend: a refusal waits as long as it says.
 */
async function post(from: Page, path: string, data: object, csrfToken?: string): Promise<void> {
  const send = () =>
    from.request.post(`${urls.gateway}${path}`, {
      data,
      headers: { Origin: urls.web, ...(csrfToken && { 'X-CSRF-Token': csrfToken }) },
    });
  let response = await send();
  if (response.status() === 429) {
    const seconds = Number(response.headers()['retry-after'] ?? '60');
    await new Promise((resolve) => setTimeout(resolve, (seconds + 1) * 1000));
    response = await send();
  }
  expect(response.ok(), `${path} answered ${String(response.status())}`).toBe(true);
}

async function signInOn(browser: Browser, device: { userAgent: string }): Promise<Page> {
  const other = await open(browser, device);
  await post(other, '/session/sign-in', account);
  return other;
}

function deviceRows(on: Page): Locator {
  return on.getByRole('region', { name: 'Cihazlar' }).getByRole('listitem');
}

/** The device's next request finds its session gone: it lands on signing in. */
async function expectSignedOut(device: Page) {
  await device.goto('/tr/account/security');
  await device.waitForURL(/\/tr\/sign-in/);
}

/** What the streaming service answers the profile's own list with, past the web app. */
async function myListStatus(of: Page, profileId: string): Promise<number> {
  return (await of.request.get(`${urls.gateway}/streaming/profiles/${profileId}/my-list`)).status();
}

async function mainProfileId(): Promise<string> {
  const response = await page.request.get(`${urls.gateway}/auth/profiles`);
  const id = ((await response.json()) as { id: string }[])[0]?.id;
  if (!id) {
    throw new Error('The new account has no profile.');
  }
  return id;
}

test.beforeAll(async ({ browser }) => {
  // Waiting out the credential limit may take a minute.
  test.setTimeout(3 * 60_000);
  page = await open(browser, devices.chrome);
  await post(page, '/session/register', account);
});

test.afterAll(async ({ browser }) => {
  test.setTimeout(3 * 60_000);
  // A fresh sign-in: the run may have stopped anywhere.
  const last = await signInOn(browser, devices.chrome);
  const session = (await (await last.request.get(`${urls.gateway}/session`)).json()) as { csrfToken: string };
  await post(last, '/session/deletion', { password: account.password }, session.csrfToken);
  await Promise.all(browser.contexts().map((context) => context.close()));
});

test('a sign-in from a new device sends an alert, one from a known kind does not', async ({ browser }) => {
  sameKind = await signInOn(browser, devices.chrome);
  firefox = await signInOn(browser, devices.firefox);

  const alert = await waitForEmail(account.email, alertSubject);
  expect(alert).toContain(devices.firefox.label);
  // Neither signing up nor the second Chrome sent one; both came before it.
  expect(await emailsTo(account.email, alertSubject)).toHaveLength(1);

  // The e-mail leads to the devices, where the sign-in it warns of is listed.
  await page.goto(linkTo(alert, '/account/security'));
  await expect(deviceRows(page)).toHaveCount(3);
  await expect(deviceRows(page).filter({ hasText: 'Bu cihaz' })).toContainText(devices.chrome.label);
  await expect(deviceRows(page).filter({ hasText: devices.firefox.label })).toHaveCount(1);
});

test('a PIN locks a profile for every sign-in, in the web app and in the streaming service', async () => {
  const profileId = await mainProfileId();
  // The streaming service hears of the new profile through an event.
  await expect.poll(() => myListStatus(page, profileId), { timeout: 30_000 }).toBe(200);

  await page.goto('/tr/profiles');
  await page.getByRole('button', { name: 'Profilleri yönet' }).click();
  await page.getByRole('button', { name: 'Main, düzenle' }).click();
  await page.getByRole('button', { name: 'PIN koy' }).click();
  const settings = page.getByRole('dialog', { name: 'Main için PIN koy' });
  await settings.getByLabel('Yeni PIN').fill(pin);
  await settings.getByLabel('Mevcut şifre').fill(`${account.password}-wrong`);
  await settings.getByRole('button', { name: 'Kaydet' }).click();
  await expect(settings.getByText('Şifre hatalı.')).toBeVisible();
  await settings.getByLabel('Mevcut şifre').fill(account.password);
  await settings.getByRole('button', { name: 'Kaydet' }).click();
  await expect(settings).toBeHidden();

  // Enforced past the web app too, for the sign-in that set it as well.
  await expect.poll(() => myListStatus(page, profileId), { timeout: 30_000 }).toBe(403);

  await page.getByRole('button', { name: 'Bitti' }).click();
  await page.getByRole('button', { name: 'Main, PIN ile kilitli' }).click();
  const prompt = page.getByRole('dialog', { name: 'Main için PIN' });
  await prompt.getByLabel('PIN').fill('1111');
  await prompt.getByRole('button', { name: 'Aç' }).click();
  await expect(prompt.getByText('PIN yanlış.')).toBeVisible();
  expect(await myListStatus(page, profileId)).toBe(403);

  await prompt.getByLabel('PIN').fill(pin);
  await prompt.getByRole('button', { name: 'Aç' }).click();
  await page.waitForURL((url) => !url.pathname.endsWith('/profiles'));
  expect(await myListStatus(page, profileId)).toBe(200);

  // Open for this sign-in from now on: choosing it again asks nothing.
  await page.goto('/tr/profiles');
  await page.getByRole('button', { name: 'Main, PIN ile kilitli' }).click();
  await page.waitForURL((url) => !url.pathname.endsWith('/profiles'));

  // Still locked for the others.
  expect(await myListStatus(sameKind, profileId)).toBe(403);
  await sameKind.goto('/tr/profiles');
  await sameKind.getByRole('button', { name: 'Main, PIN ile kilitli' }).click();
  await expect(sameKind.getByRole('dialog', { name: 'Main için PIN' })).toBeVisible();
});

test('signing a device out, then all the others, sends them to sign in at once', async () => {
  await page.goto('/tr/account/security');
  await page.getByRole('button', { name: `Çıkış yap: ${devices.firefox.label}` }).click();
  await expect(deviceRows(page)).toHaveCount(2);
  await expectSignedOut(firefox);

  await page.getByRole('button', { name: 'Diğer tüm cihazlardan çıkış yap' }).click();
  await page
    .getByRole('dialog', { name: 'Diğer cihazlardan çıkış yapılsın mı?' })
    .getByRole('button', { name: 'Diğer tüm cihazlardan çıkış yap' })
    .click();
  await expect(page.getByText('Diğer bütün cihazlardan çıkış yapıldı.')).toBeVisible();
  await expect(deviceRows(page)).toHaveCount(1);
  await expectSignedOut(sameKind);

  // This one stays signed in.
  await page.reload();
  await expect(deviceRows(page)).toContainText('Bu cihaz');
});

test('the alert is turned off from the e-mail, by the mail program and by its link', async ({ browser }) => {
  const alerts = page.getByRole('switch', { name: /Yeni bir cihazdan giriş yapıldığında e-posta gönder/ });
  await page.goto('/tr/account/security');
  await expect(alerts).toBeChecked();

  // What a mail program does for its own "unsubscribe" button (RFC 8058): no cookie, no page.
  const { headers } = await waitForEmailWithHeaders(account.email, alertSubject);
  expect(headers['List-Unsubscribe-Post']).toEqual(['List-Unsubscribe=One-Click']);
  const address = /<(https?:[^>]+)>/.exec(headers['List-Unsubscribe']?.[0] ?? '')?.[1] ?? '';
  const answer = await fetch(address, {
    method: 'POST',
    body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }),
  });
  expect(answer.ok).toBe(true);
  await page.reload();
  await expect(alerts).toBeEnabled();
  await expect(alerts).not.toBeChecked();

  // A new device is silent now. The reset e-mail asked for after it comes the same way: once it is here, so would the alert be.
  await signInOn(browser, devices.safari);
  const askedAt = new Date();
  await post(page, '/session/password-reset', { email: account.email });
  await waitForEmail(account.email, /şifre/i, askedAt);
  expect(await emailsTo(account.email, alertSubject)).toHaveLength(1);

  // On again from the account, and the next new device is reported.
  await alerts.click();
  await expect(alerts).toBeEnabled();
  await expect(alerts).toBeChecked();
  const signedInAt = new Date();
  await signInOn(browser, devices.edge);
  const alert = await waitForEmail(account.email, alertSubject, signedInAt);
  expect(alert).toContain(devices.edge.label);

  // The link at its foot asks first: opening it changes nothing.
  await page.goto(linkTo(alert, '/unsubscribe'));
  await expect(page.getByRole('button', { name: 'Uyarıları kapat' })).toBeEnabled();
  await page.goto('/tr/account/security');
  await expect(alerts).toBeEnabled();
  await expect(alerts).toBeChecked();
  await page.goto(linkTo(alert, '/unsubscribe'));
  await page.getByRole('button', { name: 'Uyarıları kapat' }).click();
  await expect(page.getByText('Yeni giriş uyarıları kapatıldı.')).toBeVisible();
  await page.getByRole('link', { name: 'Güvenlik ayarlarına git' }).click();
  await expect(alerts).toBeEnabled();
  await expect(alerts).not.toBeChecked();
});
