import { createHash } from 'crypto';
import { verifyAddress } from '@/lib/address';
import { appendPerson, readPeople } from '@/lib/sheets';
import { parishToday } from '@/lib/requiem/rules';
import { requestsNeedingMailing, setMailingResult, type RequiemRequest } from '@/lib/requiem/store';

/**
 * Adds the person who requested a Hokihankist to the parish's Master Mailing List (the People
 * tab of the Google Sheet update-my-info uses) and, if they ticked the newsletter box, to
 * Mailchimp. Someone already on the list or in Mailchimp is left exactly as they are.
 *
 * Only the live site does this: previews and local copies record 'off', so testing a preview
 * never touches the real list. Tests switch it on with MAILING_LIST_TEST=1 and stand-ins.
 */

export const mailingListOn = () =>
  process.env.VERCEL_ENV === 'production' || (process.env.MAILING_LIST_TEST === '1' && !process.env.VERCEL);

const digits = (s: string) => s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
const lower = (s: string) => (s ?? '').trim().toLowerCase();

/** The sheet's Address_Key: "118 huntington dr|san francisco|CA|94132-1116". */
const addressKey = (line1: string, city: string, state: string, zip: string) =>
  [lower(line1), lower(city), state.trim().toUpperCase(), zip.trim()].join('|');

/**
 * Already on the list? By email; with no email (a paper form), by phone. Every request has one
 * of the two. Returns the sheet row.
 */
export function findPerson(headers: string[], rows: string[][], p: { email: string; phone: string }): number | null {
  const col = (h: string) => headers.indexOf(h);
  const cell = (row: string[], h: string) => (col(h) >= 0 ? String(row[col(h)] ?? '') : '');
  const at = (test: (row: string[]) => boolean) => {
    const i = rows.findIndex(test);
    return i >= 0 ? i + 2 : null; // row 1 is the headings
  };
  if (p.email) return at((row) => lower(cell(row, 'Email')) === lower(p.email));
  const phone = digits(p.phone);
  if (phone.length === 10) return at((row) => digits(cell(row, 'Phone')) === phone);
  return null;
}

async function addToSheet(r: RequiemRequest): Promise<{ status: 'added' | 'exists'; row: number | null }> {
  const { headers, rows } = await readPeople();
  if (!headers.includes('Email') || !headers.includes('First_Name')) throw new Error('The People tab’s headings were not found.');

  // The address as the list stores it: standard spelling and ZIP+4 when Geocodio is sure.
  let address = { line1: r.address, line2: '', city: r.city, state: r.state.toUpperCase(), zip: r.zip };
  let addressNote = '';
  const complete = !!(r.address && r.city && r.state && r.zip);
  if (complete) {
    try {
      const v = await verifyAddress({ street: r.address, city: r.city, state: r.state, zip: r.zip });
      if (v) address = { line1: v.Address_Line_1, line2: v.Address_Line_2, city: v.City, state: v.State, zip: v.ZIP };
      else addressNote = ' (address not verified)';
    } catch {
      addressNote = ' (address not verified)';
    }
  }
  const key = complete ? addressKey(address.line1, address.city, address.state, address.zip) : '|';
  const found = findPerson(headers, rows, { email: r.email, phone: r.phone });
  if (found) return { status: 'exists', row: found };

  const today = parishToday();
  const row = await appendPerson(headers, {
    First_Name: r.firstName,
    Last_Name: r.lastName,
    Email: r.email,
    Phone: digits(r.phone).length === 10 ? digits(r.phone) : r.phone,
    Address_Line_1: complete ? address.line1 : r.address,
    Address_Line_2: address.line2,
    City: complete ? address.city : r.city,
    State: complete ? address.state : r.state,
    ZIP: complete ? address.zip : r.zip,
    Country: 'US',
    Address_Key: complete ? key : '',
    Email_OK: r.email ? (r.newsletter ? 'Yes' : 'No') : '',
    Physical_Mail_OK: complete ? 'Yes' : '',
    Status: 'Active',
    Last_Verified: today,
    Notes: `Added from a Hokihankist request (${r.source === 'paper' ? 'paper form' : 'website'}), ${today}${addressNote}`,
  });
  return { status: 'added', row };
}

// --- Mailchimp ------------------------------------------------------------------------

function mailchimpBase(): string {
  if (process.env.MAILCHIMP_BASE_URL && !process.env.VERCEL) return process.env.MAILCHIMP_BASE_URL;
  const dc = (process.env.MAILCHIMP_API_KEY ?? '').split('-')[1] || 'us18';
  return `https://${dc}.api.mailchimp.com/3.0`;
}

async function mc(path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const key = process.env.MAILCHIMP_API_KEY;
  if (!key) throw new Error('MAILCHIMP_API_KEY is not set.');
  const res = await fetch(`${mailchimpBase()}${path}`, {
    ...init,
    headers: { Authorization: `Basic ${Buffer.from(`stmary:${key}`).toString('base64')}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** The audience to add people to: MAILCHIMP_AUDIENCE_ID, or the account's only audience. */
async function audienceId(): Promise<string> {
  if (process.env.MAILCHIMP_AUDIENCE_ID) return process.env.MAILCHIMP_AUDIENCE_ID;
  const { status, body } = await mc('/lists?fields=lists.id,total_items&count=10');
  if (status !== 200) throw new Error(`Mailchimp lists: ${status}`);
  if (body.lists?.length !== 1) throw new Error(`Mailchimp has ${body.lists?.length ?? 0} audiences; set MAILCHIMP_AUDIENCE_ID.`);
  return body.lists[0].id;
}

async function addToMailchimp(r: RequiemRequest): Promise<'added' | 'exists' | 'not asked'> {
  if (!r.newsletter || !r.email) return 'not asked';
  const list = await audienceId();
  const hash = createHash('md5').update(lower(r.email)).digest('hex');
  const existing = await mc(`/lists/${list}/members/${hash}?fields=status`);
  // Anyone Mailchimp already knows (subscribed, unsubscribed, cleaned…) is left as they are.
  if (existing.status === 200) return 'exists';
  if (existing.status !== 404) throw new Error(`Mailchimp member lookup: ${existing.status}`);
  const created = await mc(`/lists/${list}/members`, {
    method: 'POST',
    body: JSON.stringify({
      email_address: lower(r.email),
      status: 'subscribed',
      merge_fields: { FNAME: r.firstName, LNAME: r.lastName },
      tags: ['Hokihankist'],
    }),
  });
  if (created.status === 200) return 'added';
  // Added a moment ago, or someone who asked Mailchimp to forget them: leave it.
  if (created.status === 400 && /exists|forgotten|compliance/i.test(`${created.body.title} ${created.body.detail}`)) return 'exists';
  throw new Error(`Mailchimp add: ${created.status} ${created.body.title ?? ''}`.trim());
}

// --- Both ----------------------------------------------------------------------------

/** Tries whichever of the two steps hasn't succeeded yet, and records how it went. Never throws. */
export async function syncMailingList(r: RequiemRequest): Promise<{ mailingList: string; mailchimp: string }> {
  if (!mailingListOn()) {
    await setMailingResult(r.id, { mailingList: 'off', mailingListRow: null, mailchimp: 'off', error: '' }).catch(() => {});
    return { mailingList: 'off', mailchimp: 'off' };
  }
  const errors: string[] = [];
  let mailingList = r.mailingList;
  let mailingListRow = r.mailingListRow;
  let mailchimp = r.mailchimp;
  if (mailingList === '' || mailingList === 'failed') {
    try {
      const done = await addToSheet(r);
      mailingList = done.status;
      mailingListRow = done.row;
    } catch (err) {
      mailingList = 'failed';
      errors.push(`Sheet: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (mailchimp === '' || mailchimp === 'failed') {
    try {
      mailchimp = await addToMailchimp(r);
    } catch (err) {
      mailchimp = 'failed';
      errors.push(`Mailchimp: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (errors.length) console.error('[requiem mailing list]', r.id, errors.join('; '));
  await setMailingResult(r.id, { mailingList, mailingListRow, mailchimp, error: errors.join('; ') }).catch((err) =>
    console.error('[requiem mailing list] could not record the result:', err instanceof Error ? err.message : err),
  );
  return { mailingList, mailchimp };
}

/** The daily job: tries again for recent requests whose list or Mailchimp step failed. */
export async function retryMailingList(): Promise<{ tried: number; done: number }> {
  if (!mailingListOn()) return { tried: 0, done: 0 };
  const waiting = await requestsNeedingMailing();
  let done = 0;
  for (const r of waiting) {
    const res = await syncMailingList(r);
    if (res.mailingList !== 'failed' && res.mailchimp !== 'failed') done++;
  }
  return { tried: waiting.length, done };
}
