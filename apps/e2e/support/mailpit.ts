import { expect } from '@playwright/test';
import { urls } from './environment';

interface MessageSummary {
  readonly ID: string;
  readonly Subject: string;
  readonly Created: string;
}

async function search(address: string): Promise<MessageSummary[]> {
  const query = new URLSearchParams({ query: `to:"${address}"` });
  const response = await fetch(`${urls.mailpit}/api/v1/search?${query.toString()}`);
  return ((await response.json()) as { messages: MessageSummary[] }).messages;
}

async function textOf(id: string): Promise<string> {
  const response = await fetch(`${urls.mailpit}/api/v1/message/${id}`);
  const message = (await response.json()) as { Text: string; HTML: string };
  return `${message.Text}\n${message.HTML}`;
}

async function waitForMessage(address: string, subject: RegExp, after: Date): Promise<string> {
  let found: MessageSummary | undefined;
  await expect
    .poll(
      async () => {
        found = (await search(address)).find(
          (message) => subject.test(message.Subject) && new Date(message.Created) >= after,
        );
        return found !== undefined;
      },
      { message: `an e-mail to ${address} matching ${String(subject)}`, timeout: 60_000, intervals: [1000] },
    )
    .toBe(true);
  return found?.ID ?? '';
}

/** The newest e-mail to `address` whose subject matches, waited for (Notification sends from a queue). */
export async function waitForEmail(address: string, subject: RegExp, after = new Date(0)): Promise<string> {
  return textOf(await waitForMessage(address, subject, after));
}

/** The same e-mail with its headers, for what a mail program acts on rather than shows. */
export async function waitForEmailWithHeaders(
  address: string,
  subject: RegExp,
  after = new Date(0),
): Promise<{ body: string; headers: Record<string, string[]> }> {
  const id = await waitForMessage(address, subject, after);
  const response = await fetch(`${urls.mailpit}/api/v1/message/${id}/headers`);
  return { body: await textOf(id), headers: (await response.json()) as Record<string, string[]> };
}

/** Every e-mail to `address` so far whose subject matches, newest first. */
export async function emailsTo(address: string, subject: RegExp): Promise<string[]> {
  const messages = (await search(address)).filter((message) => subject.test(message.Subject));
  return Promise.all(messages.map((message) => textOf(message.ID)));
}

/** The first link in an e-mail that goes to `path` on the web app. */
export function linkTo(body: string, path: string): string {
  const pattern = new RegExp(`https?://[^\\s"'<>]+${path.replace(/[/]/g, '\\/')}[^\\s"'<>]*`);
  const link = pattern.exec(body)?.[0];
  if (!link) {
    throw new Error(`No link to ${path} in the e-mail.`);
  }
  return link.replaceAll('&amp;', '&');
}
