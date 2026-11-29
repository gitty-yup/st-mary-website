/**
 * US address check with Geocodio: the standard spelling and a ZIP+4, as the Master Mailing
 * List stores them. Used by update-my-info and when a Hokihankist requester is added to the list.
 */

export interface VerifiedAddress {
  Address_Line_1: string;
  Address_Line_2: string;
  City: string;
  State: string;
  ZIP: string; // ZIP+4 format e.g. 92627-3208 when available
}

function toTitle(s: string): string {
  return (s ?? '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

const GOOD_ACCURACY = new Set(['rooftop', 'point', 'range_interpolation']);

/** Tests may point this at a stand-in (never on Vercel). */
const geocodioBase = () =>
  process.env.GEOCODIO_BASE_URL && !process.env.VERCEL ? process.env.GEOCODIO_BASE_URL : 'https://api.geocod.io';

/**
 * The verified address, or null if Geocodio isn't confident. Throws if Geocodio can't be reached.
 */
export async function verifyAddress(a: { street: string; street2?: string; city: string; state: string; zip?: string }): Promise<VerifiedAddress | null> {
  const q = [a.street.trim(), a.street2?.trim() || null, `${a.city.trim()}, ${a.state.trim()} ${(a.zip ?? '').trim()}`]
    .filter(Boolean)
    .join(' ');
  const params = new URLSearchParams({ q, api_key: process.env.GEOCODIO_API_KEY ?? '', fields: 'zip4' });
  const apiRes = await fetch(`${geocodioBase()}/v1.7/geocode?${params}`);
  if (!apiRes.ok) throw new Error(`Geocodio API ${apiRes.status}`);

  const data = await apiRes.json();
  const results: any[] = data.results ?? [];
  if (!results.length) return null;
  const top = results[0];
  const ac = top.address_components;
  if (!GOOD_ACCURACY.has(top.accuracy_type) || !ac?.zip) return null;

  // fields.zip4.zip9 is an array of full ZIP+4 strings e.g. ["92604-1234"]
  const zip9 = top.fields?.zip4?.zip9;
  const zipFull = Array.isArray(zip9) && zip9[0] ? zip9[0] : ac.zip4 ? `${ac.zip}-${ac.zip4}` : ac.zip;
  // formatted_address = "148 22nd St, Costa Mesa, CA 92627" — take the street portion
  const streetPart = (top.formatted_address ?? '').split(',')[0].trim();
  return {
    Address_Line_1: toTitle(streetPart || `${ac.number ?? ''} ${ac.formatted_street ?? ''}`.trim()),
    Address_Line_2: toTitle((a.street2 ?? '').trim()), // Geocodio doesn't parse secondary; preserve user's input
    City: toTitle(ac.city ?? ''),
    State: (ac.state ?? '').toUpperCase(),
    ZIP: zipFull,
  };
}
