import type { NextApiRequest, NextApiResponse } from 'next';
import { verifyAddress } from '@/lib/address';

export type { VerifiedAddress } from '@/lib/address';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).end();

  const { street, street2, city, state, zip } = req.body ?? {};
  if (!street || !city || !state) {
    return res.status(400).json({ error: 'Street, city, and state are required.' });
  }

  try {
    const verified = await verifyAddress({ street, street2, city, state, zip });
    return res.status(200).json(verified ? { verified: true, address: verified } : { verified: false });
  } catch (err) {
    console.error('[verify-address]', err);
    return res.status(200).json({ verified: false, serviceError: true });
  }
}
