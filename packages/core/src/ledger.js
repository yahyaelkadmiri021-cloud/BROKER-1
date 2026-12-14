const SIDES = new Set(['debit', 'credit']);

function requiredText(value, name) {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} is required`);
  return value.trim();
}

/**
 * Build an immutable, balanced double-entry ledger transaction.
 * This records accounting intent only; it does not move money or settle payments.
 */
export function createLedgerTransaction({
  id,
  idempotencyKey,
  referenceType,
  referenceId,
  currency,
  postings,
  createdAt = new Date().toISOString()
}) {
  const transactionId = requiredText(id, 'id');
  const key = requiredText(idempotencyKey, 'idempotencyKey');
  const type = requiredText(referenceType, 'referenceType');
  const reference = requiredText(referenceId, 'referenceId');
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
    throw new TypeError('currency must be a three-letter uppercase code');
  }
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) {
    throw new TypeError('createdAt must be a valid date string');
  }
  if (!Array.isArray(postings) || postings.length < 2) {
    throw new TypeError('at least two postings are required');
  }

  const seenAccounts = new Set();
  let debitTotal = 0n;
  let creditTotal = 0n;
  const normalized = postings.map((posting, index) => {
    if (!posting || typeof posting !== 'object' || Array.isArray(posting)) {
      throw new TypeError(`postings[${index}] must be an object`);
    }
    const accountId = requiredText(posting.accountId, `postings[${index}].accountId`);
    if (seenAccounts.has(accountId)) throw new TypeError('each account may appear only once per transaction');
    seenAccounts.add(accountId);
    if (!SIDES.has(posting.side)) throw new TypeError(`postings[${index}].side must be debit or credit`);
    if (!Number.isSafeInteger(posting.amountMinor) || posting.amountMinor <= 0) {
      throw new TypeError(`postings[${index}].amountMinor must be a positive safe integer`);
    }
    if (posting.currency !== undefined && posting.currency !== currency) {
      throw new TypeError('all postings must use the transaction currency');
    }
    if (posting.side === 'debit') debitTotal += BigInt(posting.amountMinor);
    else creditTotal += BigInt(posting.amountMinor);
    return Object.freeze({ accountId, side: posting.side, amountMinor: posting.amountMinor, currency });
  });

  if (debitTotal !== creditTotal) throw new RangeError('ledger transaction must balance debits and credits');
  if (debitTotal > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('ledger transaction total exceeds the safe integer range');
  }

  return Object.freeze({
    id: transactionId,
    idempotencyKey: key,
    referenceType: type,
    referenceId: reference,
    currency,
    totalMinor: Number(debitTotal),
    postings: Object.freeze(normalized),
    createdAt
  });
}
