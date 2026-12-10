import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { transitionTask, transitionOrder, calculateCommission } from '../../../packages/core/src/index.js';

const collections = ['agents', 'listings', 'orders', 'tasks', 'users', 'audit', 'suppliers', 'offers', 'quotes', 'approvals', 'ledger'];

function validateInventoryUpdate(inventory, current) {
  if (!inventory || typeof inventory !== 'object' ||
      !Number.isSafeInteger(inventory.quantityOnHand) || inventory.quantityOnHand < 0 ||
      (inventory.reorderThreshold !== undefined &&
        (!Number.isSafeInteger(inventory.reorderThreshold) || inventory.reorderThreshold < 0))) {
    return 'invalid_inventory_update';
  }
  const reserved = current.reservedQuantity ?? 0;
  if (!Number.isSafeInteger(reserved) || reserved < 0) return 'invalid_inventory_state';
  if (inventory.quantityOnHand < reserved) return 'below_reserved_quantity';
  return null;
}

function applyInventoryReservationTransition(order, nextStatus, actorId, at, offer) {
  const reservation = order.inventoryReservation;
  if (!reservation || reservation.status !== 'reserved' || !offer?.inventory) {
    return { order, offer: null };
  }
  const quantity = reservation.quantity;
  const inventory = offer.inventory;
  const onHand = inventory.quantityOnHand;
  const reserved = inventory.reservedQuantity ?? 0;
  if (!Number.isSafeInteger(quantity) || quantity < 1 ||
      !Number.isSafeInteger(onHand) || onHand < 0 ||
      !Number.isSafeInteger(reserved) || reserved < quantity ||
      reserved > onHand || onHand < quantity) {
    const error = new Error('inventory reservation is inconsistent with offer stock');
    error.code = 'inventory_reservation_inconsistent';
    throw error;
  }
  if (!['cancelled', 'declined', 'delivered', 'completed'].includes(nextStatus)) {
    return { order, offer: null };
  }
  const fulfilled = nextStatus === 'delivered' || nextStatus === 'completed';
  const nextOnHand = onHand - (fulfilled ? quantity : 0);
  const nextReserved = reserved - quantity;
  const nextAvailable = nextOnHand - nextReserved;
  const eventType = fulfilled ? 'inventory.fulfilled' : 'inventory.reservation_released';
  const updatedOffer = {
    ...offer,
    inventory: {
      ...inventory, quantityOnHand: nextOnHand, reservedQuantity: nextReserved,
      availableQuantity: nextAvailable, updatedAt: at
    },
    availabilityStatus: nextAvailable === 0
      ? 'unavailable'
      : (offer.availabilityStatus === 'unavailable' ? 'request_confirmation' : offer.availabilityStatus),
    updatedAt: at,
    inventoryEvents: [...(offer.inventoryEvents ?? []), {
      type: eventType, orderId: order.id, quantity, actorId, at,
      quantityOnHand: nextOnHand, reservedQuantity: nextReserved,
      availableQuantity: nextAvailable
    }]
  };
  const updatedOrder = {
    ...order,
    inventoryReservation: {
      ...reservation, status: fulfilled ? 'fulfilled' : 'released',
      ...(fulfilled ? { fulfilledAt: at } : { releasedAt: at }),
      updatedAt: at
    }
  };
  return { order: updatedOrder, offer: updatedOffer };
}

function reconcileCommissionLedger(orders, ledger) {
  const orderRows = [...orders.values()];
  const ledgerRows = [...ledger.values()];
  const accruals = ledgerRows.filter((entry) => entry.type === 'order_commission_accrual');
  const adjustments = ledgerRows.filter((entry) => entry.type === 'commission_adjustment');
  const accrualsByOrder = new Map();
  for (const entry of accruals) {
    const group = accrualsByOrder.get(entry.orderId) ?? [];
    group.push(entry);
    accrualsByOrder.set(entry.orderId, group);
  }
  const accrualByOrder = new Map([...accrualsByOrder].map(([orderId, entries]) => [orderId, entries[0]]));
  const issues = [];
  const totals = new Map();
  const addIssue = (code, orderId, entryId = null) => issues.push({ code, orderId, ...(entryId ? { entryId } : {}) });

  for (const order of orderRows) {
    const matching = accrualsByOrder.get(order.id) ?? [];
    if (order.status === 'completed' && matching.length === 0) addIssue('missing_accrual', order.id);
    if (matching.length > 1) {
      for (const duplicate of matching.slice(1)) addIssue('duplicate_accrual', order.id, duplicate.id);
    }
  }
  for (const accrual of accruals) {
    const order = orders.get(accrual.orderId);
    if (!order) { addIssue('order_not_found', accrual.orderId, accrual.id); continue; }
    if (order.status !== 'completed') addIssue('order_not_completed', order.id, accrual.id);
    if (order.currency !== accrual.currency || order.budgetMinor !== accrual.amountMinor) {
      addIssue('source_amount_mismatch', order.id, accrual.id);
    }
    if (order.requesterId !== accrual.requesterId || order.providerId !== accrual.providerId ||
        (accrual.referralRateBps > 0 ? (order.referralBeneficiaryId ?? null) : null) !== (accrual.referralBeneficiaryId ?? null)) {
      addIssue('source_party_mismatch', order.id, accrual.id);
    }
    try {
      const expected = calculateCommission({
        amountMinor: order.budgetMinor,
        platformRateBps: accrual.platformRateBps,
        referralRateBps: accrual.referralRateBps
      });
      if (expected.platformFeeMinor !== accrual.platformFeeMinor ||
          expected.referralFeeMinor !== accrual.referralFeeMinor ||
          expected.providerNetMinor !== accrual.providerNetMinor) {
        addIssue('accrual_calculation_mismatch', order.id, accrual.id);
      }
    } catch {
      addIssue('invalid_accrual_policy_or_amount', order.id, accrual.id);
    }
    const related = adjustments.filter((entry) => entry.orderId === accrual.orderId);
    if (accrualsByOrder.get(accrual.orderId)?.[0]?.id !== accrual.id) continue;
    const balance = {
      platformFeeMinor: BigInt(Number.isSafeInteger(accrual.platformFeeMinor) ? accrual.platformFeeMinor : 0),
      referralFeeMinor: BigInt(Number.isSafeInteger(accrual.referralFeeMinor) ? accrual.referralFeeMinor : 0),
      providerNetMinor: BigInt(Number.isSafeInteger(accrual.providerNetMinor) ? accrual.providerNetMinor : 0)
    };
    for (const adjustment of related) {
      const deltas = [adjustment.platformFeeDeltaMinor, adjustment.referralFeeDeltaMinor, adjustment.providerNetDeltaMinor];
      const validDeltas = deltas.every(Number.isSafeInteger);
      if (adjustment.relatedEntryId !== accrual.id || adjustment.currency !== accrual.currency ||
          !validDeltas || (validDeltas && deltas.reduce((sum, value) => sum + BigInt(value), 0n) !== 0n)) {
        addIssue('invalid_adjustment_entry', order.id, adjustment.id);
      }
      if (validDeltas) {
        balance.platformFeeMinor += BigInt(adjustment.platformFeeDeltaMinor);
        balance.referralFeeMinor += BigInt(adjustment.referralFeeDeltaMinor);
        balance.providerNetMinor += BigInt(adjustment.providerNetDeltaMinor);
      }
    }
    if (Object.values(balance).some((value) => value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))) {
      addIssue('adjusted_balance_invalid', order.id, accrual.id);
    }
    if (typeof accrual.currency === 'string') {
      const item = totals.get(accrual.currency) ?? {
        currency: accrual.currency, platformFeeMinor: 0n, referralFeeMinor: 0n,
        providerNetMinor: 0n, orderCount: 0
      };
      item.platformFeeMinor += balance.platformFeeMinor;
      item.referralFeeMinor += balance.referralFeeMinor;
      item.providerNetMinor += balance.providerNetMinor;
      item.orderCount += 1;
      totals.set(accrual.currency, item);
    }
  }
  for (const adjustment of adjustments) {
    const accrual = accrualByOrder.get(adjustment.orderId);
    if (!accrual) addIssue('orphan_adjustment', adjustment.orderId, adjustment.id);
  }
  const totalRows = [...totals.values()].map((item) => {
    const safeTotal = (value) => value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(value) : value.toString();
    const values = [item.platformFeeMinor, item.referralFeeMinor, item.providerNetMinor];
    if (values.some((value) => value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))) {
      addIssue('aggregate_total_unsafe', null);
    }
    return {
      currency: item.currency,
      platformFeeMinor: safeTotal(item.platformFeeMinor),
      referralFeeMinor: safeTotal(item.referralFeeMinor),
      providerNetMinor: safeTotal(item.providerNetMinor),
      orderCount: item.orderCount
    };
  });
  return {
    status: issues.length ? 'review_required' : 'reconciled',
    summary: {
      completedOrderCount: orderRows.filter((order) => order.status === 'completed').length,
      accrualCount: accruals.length,
      adjustmentCount: adjustments.length,
      issueCount: issues.length
    },
    totals: totalRows,
    issues
  };
}

function orderRequestFingerprint(order, approvalId) {
  const stable = (value) => {
    if (Array.isArray(value)) return value.map(stable);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  };
  const { id, createdAt, updatedAt, ...request } = order;
  return createHash('sha256').update(JSON.stringify(stable({ approvalId, order: request }))).digest('hex');
}

class AppendOnlyMap extends Map {
  set(id, value) {
    if (this.has(id)) {
      if (JSON.stringify(this.get(id)) === JSON.stringify(value)) return this;
      throw new Error('ledger is append-only');
    }
    return super.set(id, value);
  }
  delete(id) {
    if (this.has(id)) throw new Error('ledger is append-only');
    return false;
  }
  clear() {
    if (this.size) throw new Error('ledger is append-only');
    return super.clear();
  }
}

class PersistentMap extends Map {
  constructor(database, collection) {
    super();
    this.database = database;
    this.collection = collection;
    const rows = database.prepare('SELECT id, value FROM records WHERE collection = ?').all(collection);
    for (const row of rows) super.set(row.id, JSON.parse(row.value));
  }
  set(id, value) {
    if (typeof id !== 'string' || !id) throw new TypeError('record id must be a non-empty string');
    const serialized = JSON.stringify(value);
    if (this.collection === 'ledger') {
      const existing = this.database.prepare('SELECT value FROM records WHERE collection = ? AND id = ?').get(this.collection, id);
      if (existing) {
        if (existing.value !== serialized) throw new Error('ledger is append-only');
        super.set(id, value);
        return this;
      }
      this.database.prepare('INSERT INTO records(collection, id, value, updated_at) VALUES (?, ?, ?, ?)')
        .run(this.collection, id, serialized, new Date().toISOString());
      return super.set(id, value);
    }
    this.database.prepare('INSERT INTO records(collection, id, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(collection, id) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
      .run(this.collection, id, serialized, new Date().toISOString());
    return super.set(id, value);
  }
  delete(id) {
    if (this.collection === 'ledger') {
      const existing = this.database.prepare('SELECT 1 AS found FROM records WHERE collection = ? AND id = ?').get(this.collection, id);
      if (existing) throw new Error('ledger is append-only');
    }
    this.database.prepare('DELETE FROM records WHERE collection = ? AND id = ?').run(this.collection, id);
    return super.delete(id);
  }
  clear() {
    if (this.collection === 'ledger') {
      const existing = this.database.prepare('SELECT 1 AS found FROM records WHERE collection = ? LIMIT 1').get(this.collection);
      if (existing) throw new Error('ledger is append-only');
    }
    this.database.prepare('DELETE FROM records WHERE collection = ?').run(this.collection);
    return super.clear();
  }
  refresh() {
    const rows = this.database.prepare('SELECT id, value FROM records WHERE collection = ?').all(this.collection);
    super.clear();
    for (const row of rows) super.set(row.id, JSON.parse(row.value));
  }
}

export function createStore({
  dbPath = null,
  commissionRates = { platformRateBps: 1000, referralRateBps: 0 }
} = {}) {
  const { platformRateBps, referralRateBps } = commissionRates;
  if (!Number.isInteger(platformRateBps) || platformRateBps < 0 || platformRateBps > 10000 ||
      !Number.isInteger(referralRateBps) || referralRateBps < 0 || referralRateBps > 10000 ||
      platformRateBps + referralRateBps > 10000) {
    throw new TypeError('commissionRates must contain valid integer basis-point rates totaling at most 10000');
  }
  const commissionPolicy = Object.freeze({ platformRateBps, referralRateBps });
  if (!dbPath) {
    const memory = {
      agents: new Map(), listings: new Map(), orders: new Map(),
      tasks: new Map(), users: new Map(), audit: new Map(),
      suppliers: new Map(), offers: new Map(), quotes: new Map(), approvals: new Map(), ledger: new AppendOnlyMap(), close() {}
    };
    memory.reconcileCommissionLedger = () => reconcileCommissionLedger(memory.orders, memory.ledger);
    memory.rateLimits = new Map();
    memory.idempotencyKeys = new Map();
    memory.accrueOrderCommission = ({ orderId, at = new Date().toISOString() }) => {
      const order = memory.orders.get(orderId);
      if (!order) return { status: 'order_not_found' };
      if (order.status !== 'completed') return { status: 'order_not_completed' };
      if (!Number.isSafeInteger(order.budgetMinor) || order.budgetMinor < 0 ||
          typeof order.currency !== 'string' || !/^[A-Z]{3}$/.test(order.currency)) return { status: 'invalid_order_amount' };
      const { platformRateBps, referralRateBps } = commissionPolicy;
      const referralBeneficiaryId = order.referralBeneficiaryId ?? null;
      if (referralRateBps > 0 && (typeof referralBeneficiaryId !== 'string' || !referralBeneficiaryId)) return { status: 'referral_beneficiary_required' };
      const id = 'commission:' + orderId;
      const existing = memory.ledger.get(id);
      if (existing) return { status: 'already_accrued', entry: existing };
      const amounts = calculateCommission({ amountMinor: order.budgetMinor, platformRateBps, referralRateBps });
      const entry = {
        id, type: 'order_commission_accrual', orderId, currency: order.currency,
        requesterId: order.requesterId, providerId: order.providerId,
        referralBeneficiaryId: referralRateBps > 0 ? referralBeneficiaryId : null,
        ...amounts, platformRateBps, referralRateBps,
        status: 'accrued_unpaid', createdAt: at
      };
      memory.ledger.set(id, entry);
      return { status: 'accrued', entry };
    };
    memory.appendCommissionAdjustment = ({
      orderId, idempotencyKey, platformFeeDeltaMinor, referralFeeDeltaMinor,
      providerNetDeltaMinor, reason, adminId, at = new Date().toISOString()
    }) => {
      if (typeof orderId !== 'string' || !orderId ||
          typeof adminId !== 'string' || !adminId ||
          typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 128 ||
          typeof reason !== 'string' || reason.trim().length < 10 || reason.trim().length > 500 ||
          ![platformFeeDeltaMinor, referralFeeDeltaMinor, providerNetDeltaMinor].every(Number.isSafeInteger)) {
        return { status: 'invalid_adjustment' };
      }
      if (BigInt(platformFeeDeltaMinor) + BigInt(referralFeeDeltaMinor) + BigInt(providerNetDeltaMinor) !== 0n ||
          (platformFeeDeltaMinor === 0 && referralFeeDeltaMinor === 0 && providerNetDeltaMinor === 0)) {
        return { status: 'adjustment_not_balanced' };
      }
      const id = 'commission-adjustment:' + idempotencyKey;
      const request = { orderId, platformFeeDeltaMinor, referralFeeDeltaMinor, providerNetDeltaMinor, reason: reason.trim(), adminId };
      const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
      const previous = memory.ledger.get(id);
      if (previous) return previous.requestHash === requestHash
        ? { status: 'already_recorded', entry: previous }
        : { status: 'idempotency_conflict' };
      const accrual = memory.ledger.get('commission:' + orderId);
      if (!accrual || accrual.type !== 'order_commission_accrual') return { status: 'accrual_not_found' };
      const adjustments = [...memory.ledger.values()].filter((entry) =>
        entry.type === 'commission_adjustment' && entry.orderId === orderId);
      const balances = {
        platformFeeMinor: BigInt(accrual.platformFeeMinor),
        referralFeeMinor: BigInt(accrual.referralFeeMinor),
        providerNetMinor: BigInt(accrual.providerNetMinor)
      };
      for (const adjustment of adjustments) {
        balances.platformFeeMinor += BigInt(adjustment.platformFeeDeltaMinor);
        balances.referralFeeMinor += BigInt(adjustment.referralFeeDeltaMinor);
        balances.providerNetMinor += BigInt(adjustment.providerNetDeltaMinor);
      }
      const next = {
        platformFeeMinor: balances.platformFeeMinor + BigInt(platformFeeDeltaMinor),
        referralFeeMinor: balances.referralFeeMinor + BigInt(referralFeeDeltaMinor),
        providerNetMinor: balances.providerNetMinor + BigInt(providerNetDeltaMinor)
      };
      if (Object.values(next).some((amount) => amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER))) {
        return { status: 'adjustment_would_make_balance_negative' };
      }
      const entry = {
        id, type: 'commission_adjustment', orderId, currency: accrual.currency,
        relatedEntryId: accrual.id, platformFeeDeltaMinor, referralFeeDeltaMinor,
        providerNetDeltaMinor, reason: reason.trim(), createdBy: adminId,
        requestHash, status: 'recorded', createdAt: at
      };
      memory.ledger.set(id, entry);
      return { status: 'recorded', entry };
    };

    memory.workers = new Map();
    memory.startWorker = (workerId, at = new Date().toISOString()) => {
      memory.workers.set(workerId, { workerId, status: 'running', startedAt: at, lastSeenAt: at });
    };
    memory.heartbeatWorker = (workerId, at = new Date().toISOString()) => {
      const current = memory.workers.get(workerId);
      memory.workers.set(workerId, {
        workerId,
        status: 'running',
        startedAt: current?.startedAt ?? at,
        lastSeenAt: at
      });
    };
    memory.stopWorker = (workerId, at = new Date().toISOString()) => {
      const current = memory.workers.get(workerId);
      if (current) memory.workers.set(workerId, { ...current, status: 'stopped', lastSeenAt: at });
    };
    memory.getWorkerHealth = ({ now = Date.now(), staleAfterMs = 30000 } = {}) => {
      const rows = [...memory.workers.values()];
      const active = rows.filter((item) => item.status === 'running' && now - Date.parse(item.lastSeenAt) <= staleAfterMs);
      return {
        activeCount: active.length,
        staleCount: rows.filter((item) => item.status === 'running' && now - Date.parse(item.lastSeenAt) > staleAfterMs).length,
        lastHeartbeatAt: rows.map((item) => item.lastSeenAt).sort().at(-1) ?? null,
        staleAfterMs
      };
    };
    memory.insertUnique = (collection, id, value) => {
      if (!collections.includes(collection)) throw new TypeError('unknown record collection');
      if (typeof id !== 'string' || !id) throw new TypeError('record id must be a non-empty string');
      const target = memory[collection];
      if (target.has(id)) return false;
      target.set(id, value);
      return true;
    };
    memory.insertUserIfEmailAbsent = (user) => {
      if ([...memory.users.values()].some((item) => item.email === user.email)) return false;
      memory.users.set(user.id, user);
      return true;
    };
    memory.requestOrchestrationCancellation = (taskId, ownerId, at = new Date().toISOString()) => {
      const task = memory.tasks.get(taskId);
      if (!task || task.kind !== 'orchestration' || (ownerId && task.ownerId !== ownerId)) {
        const error = new Error('orchestration not found'); error.code = 'orchestration_not_found'; throw error;
      }
      if (['completed', 'failed', 'cancelled'].includes(task.status)) {
        return { accepted: false, status: task.status };
      }
      const immediate = task.status !== 'in_progress';
      const updated = {
        ...task,
        ...(immediate ? { status: 'cancelled', cancelledAt: at } : { cancelRequestedAt: at }),
        updatedAt: at,
        events: [...(task.events ?? []), {
          type: immediate ? 'orchestration.cancelled' : 'orchestration.cancel_requested',
          at
        }]
      };
      memory.tasks.set(taskId, updated);
      return { accepted: true, status: updated.status, cancellationRequested: !immediate };
    };
    memory.completeTaskWithLease = (taskId, workerId, result, at = new Date().toISOString()) => {
      const task = memory.tasks.get(taskId);
      if (!task) return { status: 'lease_lost' };
      if (task.cancelRequestedAt || task.status === 'cancelled') return { status: 'cancel_requested', task };
      const completed = {
        ...transitionTask(task, 'completed', task.assignedTo, at),
        result: { ...result, completedAt: at }
      };
      memory.tasks.set(taskId, completed);
      return { status: 'completed', task: completed };
    };
    memory.createOrderFromApproval = ({ order, approvalId, principalId, idempotencyKey, at = new Date().toISOString() }) => {
      if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
        const error = new Error('a valid idempotency key is required'); error.code = 'invalid_idempotency_key'; throw error;
      }
      const scope = 'order:' + principalId;
      const key = scope + '|' + idempotencyKey;
      const requestHash = orderRequestFingerprint(order, approvalId);
      const previous = memory.idempotencyKeys.get(key);
      if (previous) {
        if (previous.requestHash !== requestHash) {
          const error = new Error('idempotency key was already used for a different order request');
          error.code = 'idempotency_conflict';
          throw error;
        }
        return { duplicate: true, order: memory.orders.get(previous.resourceId) ?? null };
      }
      const approval = memory.approvals.get(approvalId);
      if (!approval || approval.status !== 'authorized') {
        const error = new Error('approval is missing or already used'); error.code = 'approval_not_usable'; throw error;
      }
      if (approval.principalId !== principalId || approval.quoteId !== order.quoteId) {
        const error = new Error('approval does not authorize this order'); error.code = 'approval_mismatch'; throw error;
      }
      if (Date.parse(approval.expiresAt) <= Date.parse(at)) {
        const error = new Error('approval has expired'); error.code = 'approval_expired'; throw error;
      }
      if (order.budgetMinor > approval.maxTotalMinor || order.currency !== approval.currency) {
        const error = new Error('order exceeds approval limits'); error.code = 'approval_limit_exceeded'; throw error;
      }
      let orderToSave = order;
      let reservedOffer = null;
      if (order.offerId) {
        const offer = memory.offers.get(order.offerId);
        if (offer?.inventory) {
          const quantity = order.quantity;
          const inventory = offer.inventory;
          const onHand = inventory.quantityOnHand;
          const reserved = inventory.reservedQuantity ?? 0;
          const available = onHand - reserved;
          if (!Number.isSafeInteger(quantity) || quantity < 1 ||
              !Number.isSafeInteger(onHand) || onHand < 0 ||
              !Number.isSafeInteger(reserved) || reserved < 0 || reserved > onHand ||
              !Number.isSafeInteger(available) || available < quantity) {
            const error = new Error('insufficient tracked inventory'); error.code = 'insufficient_inventory'; throw error;
          }
          const nextReserved = reserved + quantity;
          const nextAvailable = onHand - nextReserved;
          reservedOffer = {
            ...offer,
            inventory: { ...inventory, reservedQuantity: nextReserved, availableQuantity: nextAvailable, updatedAt: at },
            availabilityStatus: nextAvailable === 0 ? 'unavailable' : offer.availabilityStatus,
            updatedAt: at,
            inventoryEvents: [...(offer.inventoryEvents ?? []), {
              type: 'inventory.reserved', orderId: order.id, quantity,
              previousReservedQuantity: reserved, reservedQuantity: nextReserved,
              availableQuantity: nextAvailable, actorId: principalId, at
            }]
          };
          orderToSave = { ...order, inventoryReservation: { offerId: offer.id, quantity, status: 'reserved', reservedAt: at } };
        }
      }
      if (!memory.insertUnique('orders', orderToSave.id, orderToSave)) {
        const error = new Error('order already exists'); error.code = 'order_exists'; throw error;
      }
      if (reservedOffer) memory.offers.set(reservedOffer.id, reservedOffer);
      memory.approvals.set(approvalId, { ...approval, status: 'used', usedAt: at });
      memory.idempotencyKeys.set(key, { resourceId: orderToSave.id, requestHash, createdAt: at });
      return { duplicate: false, order: orderToSave };
    };
    memory.transitionOrder = ({ orderId, nextStatus, actorId, at = new Date().toISOString() }) => {
      const order = memory.orders.get(orderId);
      if (!order) return { status: 'order_not_found' };
      try {
        const transitioned = transitionOrder(order, nextStatus, { actorId, at });
        const { order: updated, offer: updatedOffer } = applyInventoryReservationTransition(
          transitioned, nextStatus, actorId, at, order.inventoryReservation
            ? memory.offers.get(order.inventoryReservation.offerId) : null
        );
        if (updatedOffer) memory.offers.set(updatedOffer.id, updatedOffer);
        memory.orders.set(orderId, updated);
        return { status: 'transitioned', order: updated };
      } catch (error) {
        if (error.message?.startsWith('Invalid order transition:')) return { status: 'invalid_transition' };
        throw error;
      }
    };
    memory.attachDeliveryEvidence = ({ orderId, providerId, evidence }) => {
      const order = memory.orders.get(orderId);
      if (!order) return { status: 'order_not_found' };
      if (order.providerId !== providerId) return { status: 'provider_mismatch' };
      if (order.status !== 'in_progress') return { status: 'order_not_in_progress' };
      if (order.deliveryEvidence) return { status: 'evidence_already_submitted' };
      const updated = { ...order, deliveryEvidence: evidence, updatedAt: evidence.submittedAt };
      memory.orders.set(orderId, updated);
      return { status: 'attached', order: updated };
    };
    memory.reviewDeliveryEvidence = ({ orderId, requesterId, review }) => {
      const order = memory.orders.get(orderId);
      if (!order) return { status: 'order_not_found' };
      if (order.requesterId !== requesterId) return { status: 'requester_mismatch' };
      if (order.deliveryReview) return { status: 'review_already_recorded' };
      if (order.status !== 'delivered' || !order.deliveryEvidence) return { status: 'delivery_not_reviewable' };
      const nextStatus = review.decision === 'accepted' ? 'completed' : 'disputed';
      const event = { type: 'order.delivery_evidence_reviewed', from: order.status, to: nextStatus, actorId: requesterId, at: review.reviewedAt };
      const updated = {
        ...order, status: nextStatus, deliveryReview: review, updatedAt: review.reviewedAt,
        events: [...(order.events ?? []), event]
      };
      memory.orders.set(orderId, updated);
      return { status: 'reviewed', order: updated };
    };
    memory.submitOrderReview = ({ orderId, requesterId, review }) => {
      const order = memory.orders.get(orderId);
      if (!order) return { status: 'order_not_found' };
      if (order.requesterId !== requesterId) return { status: 'requester_mismatch' };
      if (order.status !== 'completed') return { status: 'order_not_completed' };
      if (order.customerReview) return { status: 'review_already_recorded' };
      const updated = { ...order, customerReview: review, updatedAt: review.createdAt,
        events: [...(order.events ?? []), { type: 'order.review_submitted', actorId: requesterId, reviewId: review.id, at: review.createdAt }] };
      memory.orders.set(orderId, updated);
      return { status: 'submitted', order: updated };
    };
    memory.openOrderDispute = ({ orderId, openedBy, dispute }) => {
      const order = memory.orders.get(orderId);
      if (!order) return { status: 'order_not_found' };
      if (order.status !== 'disputed') return { status: 'order_not_disputed' };
      if (![order.requesterId, order.providerId].includes(openedBy)) return { status: 'participant_mismatch' };
      if (order.dispute) return { status: 'dispute_already_opened' };
      const updated = { ...order, dispute, updatedAt: dispute.openedAt,
        events: [...(order.events ?? []), { type: 'order.dispute_opened', actorId: openedBy, at: dispute.openedAt }] };
      memory.orders.set(orderId, updated);
      return { status: 'opened', order: updated };
    };
    memory.addDisputeEvidence = ({ orderId, actorId, evidence }) => {
      const order = memory.orders.get(orderId);
      if (!order) return { status: 'order_not_found' };
      if (![order.requesterId, order.providerId].includes(actorId)) return { status: 'participant_mismatch' };
      if (!order.dispute || order.dispute.status !== 'open') return { status: 'dispute_not_open' };
      if ((order.dispute.evidence ?? []).length >= 50) return { status: 'evidence_limit_reached' };
      const updatedDispute = { ...order.dispute, evidence: [...(order.dispute.evidence ?? []), evidence] };
      const updated = { ...order, dispute: updatedDispute, updatedAt: evidence.submittedAt,
        events: [...(order.events ?? []), { type: 'order.dispute_evidence_added', actorId, evidenceId: evidence.id, at: evidence.submittedAt }] };
      memory.orders.set(orderId, updated);
      return { status: 'added', order: updated };
    };
    memory.resolveOrderDispute = ({ orderId, adminId, resolution }) => {
      const order = memory.orders.get(orderId);
      if (!order) return { status: 'order_not_found' };
      if (!order.dispute || order.dispute.status !== 'open' || order.status !== 'disputed') return { status: 'dispute_not_open' };
      const dispute = { ...order.dispute, status: 'resolved', resolution };
      const transitioned = { ...order, status: resolution.outcome, dispute, updatedAt: resolution.resolvedAt,
        events: [...(order.events ?? []), { type: 'order.dispute_resolved', from: 'disputed', to: resolution.outcome, actorId: adminId, resolutionId: resolution.id, at: resolution.resolvedAt }] };
      const { order: updated, offer: updatedOffer } = applyInventoryReservationTransition(
        transitioned, resolution.outcome, adminId, resolution.resolvedAt, order.inventoryReservation
          ? memory.offers.get(order.inventoryReservation.offerId) : null
      );
      if (updatedOffer) memory.offers.set(updatedOffer.id, updatedOffer);
      memory.orders.set(orderId, updated);
      return { status: 'resolved', order: updated };
    };
    memory.respondToSupplierQuote = ({ quoteId, supplierId, response, respondedAt = new Date().toISOString() }) => {
      const quote = memory.quotes.get(quoteId);
      if (!quote) return { status: 'quote_not_found' };
      if (quote.supplierId !== supplierId) return { status: 'supplier_mismatch' };
      if (quote.status !== 'supplier_confirmation_required' || quote.supplierResponseStatus) {
        return { status: 'supplier_response_not_pending' };
      }
      if (!['confirmed', 'declined'].includes(response)) return { status: 'invalid_supplier_response' };
      const deadline = quote.responseDeadlineAt ? Date.parse(quote.responseDeadlineAt) : NaN;
      const updated = {
        ...quote,
        status: response === 'confirmed' ? 'ready_for_approval' : 'supplier_declined',
        supplierResponseStatus: response,
        supplierRespondedAt: respondedAt,
        supplierResponseLate: Number.isFinite(deadline) && Date.parse(respondedAt) >= deadline
      };
      memory.quotes.set(quoteId, updated);
      return { status: 'responded', quote: updated };
    };
    memory.findIdempotentOrder = ({ principalId, idempotencyKey, quoteId, approvalId }) => {
      if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
        const error = new Error('a valid idempotency key is required'); error.code = 'invalid_idempotency_key'; throw error;
      }
      const previous = memory.idempotencyKeys.get('order:' + principalId + '|' + idempotencyKey);
      if (!previous) return null;
      const order = memory.orders.get(previous.resourceId);
      if (!order || order.quoteId !== quoteId || order.approvalId !== approvalId) {
        const error = new Error('idempotency key was already used for a different order request');
        error.code = 'idempotency_conflict';
        throw error;
      }
      return order;
    };
    memory.consumeRateLimit = (key, limit, windowMs, now = Date.now()) => {
      if (typeof key !== 'string' || !key) throw new TypeError('rate limit key is required');
      if (!Number.isInteger(limit) || limit < 1) throw new TypeError('rate limit must be a positive integer');
      if (!Number.isInteger(windowMs) || windowMs < 1) throw new TypeError('rate limit window must be a positive integer');
      if (!Number.isFinite(now)) throw new TypeError('rate limit time must be finite');
      const current = memory.rateLimits.get(key);
      if (!current || now - current.windowStartedAt >= windowMs || now < current.windowStartedAt) {
        memory.rateLimits.set(key, { windowStartedAt: now, requestCount: 1 });
        return { allowed: true, remaining: limit - 1, resetAt: now + windowMs };
      }
      if (current.requestCount >= limit) {
        return { allowed: false, remaining: 0, resetAt: current.windowStartedAt + windowMs };
      }
      current.requestCount += 1;
      return { allowed: true, remaining: limit - current.requestCount, resetAt: current.windowStartedAt + windowMs };
    };
    memory.updateOfferInventory = ({ offerId, inventory, at = new Date().toISOString() }) => {
      const offer = memory.offers.get(offerId);
      if (!offer) return { status: 'offer_not_found' };
      const current = offer.inventory ?? { quantityOnHand: 0, reservedQuantity: 0, reorderThreshold: 0 };
      const validation = validateInventoryUpdate(inventory, current);
      if (validation) return { status: validation };
      const reservedQuantity = current.reservedQuantity ?? 0;
      const nextInventory = {
        ...current, ...inventory, reservedQuantity,
        availableQuantity: inventory.quantityOnHand - reservedQuantity,
        updatedAt: at
      };
      const updated = {
        ...offer,
        inventory: nextInventory,
        availabilityStatus: nextInventory.availableQuantity === 0
          ? 'unavailable'
          : (offer.availabilityStatus === 'unavailable' ? 'request_confirmation' : offer.availabilityStatus),
        updatedAt: at,
        inventoryEvents: [...(offer.inventoryEvents ?? []), {
          quantityOnHand: nextInventory.quantityOnHand,
          previousQuantityOnHand: current.quantityOnHand,
          actorId: inventory.updatedBy, at
        }]
      };
      memory.offers.set(offerId, updated);
      return { status: 'updated', offer: updated };
    };
    return memory;
  }
  const path = resolve(dbPath);
  mkdirSync(dirname(path), { recursive: true });
  const database = new DatabaseSync(path);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL CHECK(collection IN ('agents','listings','orders','tasks','users','audit','suppliers','offers','quotes','approvals','ledger')),
      id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(collection, id)
    );
    CREATE INDEX IF NOT EXISTS records_collection_updated ON records(collection, updated_at);
    CREATE TABLE IF NOT EXISTS task_leases (task_id TEXT PRIMARY KEY, worker_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS task_leases_expiry ON task_leases(expires_at);
    CREATE TABLE IF NOT EXISTS rate_limits (
      rate_key TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL, request_count INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS rate_limits_window ON rate_limits(window_started_at);
    CREATE TABLE IF NOT EXISTS worker_heartbeats (
      worker_id TEXT PRIMARY KEY, status TEXT NOT NULL, started_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS worker_heartbeats_seen ON worker_heartbeats(status, last_seen_at);
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      scope TEXT NOT NULL, idem_key TEXT NOT NULL, resource_id TEXT NOT NULL, request_hash TEXT, created_at TEXT NOT NULL,
      PRIMARY KEY(scope, idem_key)
    );
  `);
  const idempotencyColumns = database.prepare('PRAGMA table_info(idempotency_keys)').all();
  if (!idempotencyColumns.some((column) => column.name === 'request_hash')) {
    database.exec('ALTER TABLE idempotency_keys ADD COLUMN request_hash TEXT');
  }
  const schema = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='records'").get()?.sql ?? '';
  if (!schema.includes("'approvals'") || !schema.includes("'ledger'")) {
    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec(`
        DROP INDEX IF EXISTS records_collection_updated;
        ALTER TABLE records RENAME TO records_legacy;
        CREATE TABLE records (
          collection TEXT NOT NULL CHECK(collection IN ('agents','listings','orders','tasks','users','audit','suppliers','offers','quotes','approvals','ledger')),
          id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
          PRIMARY KEY(collection, id)
        );
        INSERT INTO records(collection, id, value, updated_at) SELECT collection, id, value, updated_at FROM records_legacy;
        DROP TABLE records_legacy;
        CREATE INDEX records_collection_updated ON records(collection, updated_at);
      `);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      database.close();
      throw error;
    }
  }
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (1, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (2, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (3, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (4, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (5, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (6, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (7, ?)').run(new Date().toISOString());
  const store = Object.fromEntries(collections.map((name) => [name, new PersistentMap(database, name)]));
  store.commissionPolicy = commissionPolicy;
  store.reconcileCommissionLedger = () => {
    store.refresh('orders', 'ledger');
    return reconcileCommissionLedger(store.orders, store.ledger);
  };
  store.refresh = (...names) => { for (const name of names.length ? names : collections) store[name]?.refresh(); };
  store.startWorker = (workerId, at = new Date().toISOString()) => {
    database.prepare("INSERT INTO worker_heartbeats(worker_id, status, started_at, last_seen_at) VALUES (?, 'running', ?, ?) ON CONFLICT(worker_id) DO UPDATE SET status='running', started_at=excluded.started_at, last_seen_at=excluded.last_seen_at")
      .run(workerId, at, at);
  };
  store.heartbeatWorker = (workerId, at = new Date().toISOString()) => {
    database.prepare("INSERT INTO worker_heartbeats(worker_id, status, started_at, last_seen_at) VALUES (?, 'running', ?, ?) ON CONFLICT(worker_id) DO UPDATE SET status='running', last_seen_at=excluded.last_seen_at")
      .run(workerId, at, at);
  };
  store.stopWorker = (workerId, at = new Date().toISOString()) => {
    database.prepare("UPDATE worker_heartbeats SET status='stopped', last_seen_at=? WHERE worker_id=?")
      .run(at, workerId);
  };
  store.getWorkerHealth = ({ now = Date.now(), staleAfterMs = 30000 } = {}) => {
    const rows = database.prepare('SELECT status, last_seen_at FROM worker_heartbeats').all();
    const active = rows.filter((item) => item.status === 'running' && now - Date.parse(item.last_seen_at) <= staleAfterMs);
    return {
      activeCount: active.length,
      staleCount: rows.filter((item) => item.status === 'running' && now - Date.parse(item.last_seen_at) > staleAfterMs).length,
      lastHeartbeatAt: rows.map((item) => item.last_seen_at).sort().at(-1) ?? null,
      staleAfterMs
    };
  };
  store.accrueOrderCommission = ({ orderId, at = new Date().toISOString() }) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { database.exec('COMMIT'); return { status: 'order_not_found' }; }
      const order = JSON.parse(row.value);
      if (order.status !== 'completed') { database.exec('COMMIT'); return { status: 'order_not_completed' }; }
      if (!Number.isSafeInteger(order.budgetMinor) || order.budgetMinor < 0 ||
          typeof order.currency !== 'string' || !/^[A-Z]{3}$/.test(order.currency)) {
        database.exec('COMMIT'); return { status: 'invalid_order_amount' };
      }
      const { platformRateBps, referralRateBps } = commissionPolicy;
      const referralBeneficiaryId = order.referralBeneficiaryId ?? null;
      if (referralRateBps > 0 && (typeof referralBeneficiaryId !== 'string' || !referralBeneficiaryId)) {
        database.exec('COMMIT'); return { status: 'referral_beneficiary_required' };
      }
      const id = 'commission:' + orderId;
      const previous = database.prepare("SELECT value FROM records WHERE collection = 'ledger' AND id = ?").get(id);
      if (previous) {
        database.exec('COMMIT');
        const entry = JSON.parse(previous.value);
        store.ledger.set(id, entry);
        return { status: 'already_accrued', entry };
      }
      const amounts = calculateCommission({ amountMinor: order.budgetMinor, platformRateBps, referralRateBps });
      const entry = {
        id, type: 'order_commission_accrual', orderId, currency: order.currency,
        requesterId: order.requesterId, providerId: order.providerId,
        referralBeneficiaryId: referralRateBps > 0 ? referralBeneficiaryId : null,
        ...amounts, platformRateBps, referralRateBps,
        status: 'accrued_unpaid', createdAt: at
      };
      database.prepare("INSERT INTO records(collection, id, value, updated_at) VALUES ('ledger', ?, ?, ?)").run(id, JSON.stringify(entry), at);
      database.exec('COMMIT');
      store.ledger.set(id, entry);
      return { status: 'accrued', entry };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.appendCommissionAdjustment = ({
    orderId, idempotencyKey, platformFeeDeltaMinor, referralFeeDeltaMinor,
    providerNetDeltaMinor, reason, adminId, at = new Date().toISOString()
  }) => {
    if (typeof orderId !== 'string' || !orderId ||
        typeof adminId !== 'string' || !adminId ||
        typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 128 ||
        typeof reason !== 'string' || reason.trim().length < 10 || reason.trim().length > 500 ||
        ![platformFeeDeltaMinor, referralFeeDeltaMinor, providerNetDeltaMinor].every(Number.isSafeInteger)) {
      return { status: 'invalid_adjustment' };
    }
    if (BigInt(platformFeeDeltaMinor) + BigInt(referralFeeDeltaMinor) + BigInt(providerNetDeltaMinor) !== 0n ||
        (platformFeeDeltaMinor === 0 && referralFeeDeltaMinor === 0 && providerNetDeltaMinor === 0)) {
      return { status: 'adjustment_not_balanced' };
    }
    const id = 'commission-adjustment:' + idempotencyKey;
    const request = { orderId, platformFeeDeltaMinor, referralFeeDeltaMinor, providerNetDeltaMinor, reason: reason.trim(), adminId };
    const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    database.exec('BEGIN IMMEDIATE');
    try {
      const previousRow = database.prepare("SELECT value FROM records WHERE collection = 'ledger' AND id = ?").get(id);
      if (previousRow) {
        const previous = JSON.parse(previousRow.value);
        database.exec('COMMIT');
        store.ledger.set(id, previous);
        return previous.requestHash === requestHash
          ? { status: 'already_recorded', entry: previous }
          : { status: 'idempotency_conflict' };
      }
      const accrualRow = database.prepare("SELECT value FROM records WHERE collection = 'ledger' AND id = ?").get('commission:' + orderId);
      if (!accrualRow) { database.exec('COMMIT'); return { status: 'accrual_not_found' }; }
      const accrual = JSON.parse(accrualRow.value);
      if (accrual.type !== 'order_commission_accrual') { database.exec('COMMIT'); return { status: 'accrual_not_found' }; }
      const ledgerRows = database.prepare("SELECT value FROM records WHERE collection = 'ledger'").all();
      const adjustments = ledgerRows.map((row) => JSON.parse(row.value)).filter((entry) =>
        entry.type === 'commission_adjustment' && entry.orderId === orderId);
      const balances = {
        platformFeeMinor: BigInt(accrual.platformFeeMinor),
        referralFeeMinor: BigInt(accrual.referralFeeMinor),
        providerNetMinor: BigInt(accrual.providerNetMinor)
      };
      for (const adjustment of adjustments) {
        balances.platformFeeMinor += BigInt(adjustment.platformFeeDeltaMinor);
        balances.referralFeeMinor += BigInt(adjustment.referralFeeDeltaMinor);
        balances.providerNetMinor += BigInt(adjustment.providerNetDeltaMinor);
      }
      const next = {
        platformFeeMinor: balances.platformFeeMinor + BigInt(platformFeeDeltaMinor),
        referralFeeMinor: balances.referralFeeMinor + BigInt(referralFeeDeltaMinor),
        providerNetMinor: balances.providerNetMinor + BigInt(providerNetDeltaMinor)
      };
      if (Object.values(next).some((amount) => amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER))) {
        database.exec('COMMIT');
        return { status: 'adjustment_would_make_balance_negative' };
      }
      const entry = {
        id, type: 'commission_adjustment', orderId, currency: accrual.currency,
        relatedEntryId: accrual.id, platformFeeDeltaMinor, referralFeeDeltaMinor,
        providerNetDeltaMinor, reason: reason.trim(), createdBy: adminId,
        requestHash, status: 'recorded', createdAt: at
      };
      database.prepare("INSERT INTO records(collection, id, value, updated_at) VALUES ('ledger', ?, ?, ?)").run(id, JSON.stringify(entry), at);
      database.exec('COMMIT');
      store.ledger.set(id, entry);
      return { status: 'recorded', entry };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.insertUnique = (collection, id, value) => {
    if (!collections.includes(collection)) throw new TypeError('unknown record collection');
    if (typeof id !== 'string' || !id) throw new TypeError('record id must be a non-empty string');
    const result = database.prepare('INSERT INTO records(collection, id, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(collection, id) DO NOTHING')
      .run(collection, id, JSON.stringify(value), new Date().toISOString());
    if (result.changes === 0) return false;
    store[collection].set(id, value);
    return true;
  };
  store.updateOfferInventory = ({ offerId, inventory, at = new Date().toISOString() }) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'offers' AND id = ?").get(offerId);
      if (!row) { database.exec('COMMIT'); return { status: 'offer_not_found' }; }
      const offer = JSON.parse(row.value);
      const current = offer.inventory ?? { quantityOnHand: 0, reservedQuantity: 0, reorderThreshold: 0 };
      const validation = validateInventoryUpdate(inventory, current);
      if (validation) { database.exec('COMMIT'); return { status: validation }; }
      const reservedQuantity = current.reservedQuantity ?? 0;
      const nextInventory = {
        ...current, ...inventory, reservedQuantity,
        availableQuantity: inventory.quantityOnHand - reservedQuantity,
        updatedAt: at
      };
      const updated = {
        ...offer,
        inventory: nextInventory,
        availabilityStatus: nextInventory.availableQuantity === 0
          ? 'unavailable'
          : (offer.availabilityStatus === 'unavailable' ? 'request_confirmation' : offer.availabilityStatus),
        updatedAt: at,
        inventoryEvents: [...(offer.inventoryEvents ?? []), {
          quantityOnHand: nextInventory.quantityOnHand,
          previousQuantityOnHand: current.quantityOnHand,
          actorId: inventory.updatedBy, at
        }]
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'offers' AND id = ?")
        .run(JSON.stringify(updated), at, offerId);
      database.exec('COMMIT');
      store.offers.set(offerId, updated);
      return { status: 'updated', offer: updated };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.transitionOrder = ({ orderId, nextStatus, actorId, at = new Date().toISOString() }) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { database.exec('COMMIT'); return { status: 'order_not_found' }; }
      const order = JSON.parse(row.value);
      let updated;
      let updatedOffer = null;
      try {
        const transitioned = transitionOrder(order, nextStatus, { actorId, at });
        const offerRow = transitioned.inventoryReservation
          ? database.prepare("SELECT value FROM records WHERE collection = 'offers' AND id = ?").get(transitioned.inventoryReservation.offerId)
          : null;
        const offer = offerRow ? JSON.parse(offerRow.value) : null;
        ({ order: updated, offer: updatedOffer } = applyInventoryReservationTransition(
          transitioned, nextStatus, actorId, at, offer
        ));
      } catch (error) {
        if (error.message?.startsWith('Invalid order transition:')) {
          database.exec('COMMIT');
          return { status: 'invalid_transition' };
        }
        throw error;
      }
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), at, orderId);
      if (updatedOffer) {
        database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'offers' AND id = ?")
          .run(JSON.stringify(updatedOffer), at, updatedOffer.id);
      }
      database.exec('COMMIT');
      store.orders.set(orderId, updated);
      if (updatedOffer) store.offers.set(updatedOffer.id, updatedOffer);
      return { status: 'transitioned', order: updated };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.attachDeliveryEvidence = ({ orderId, providerId, evidence }) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { database.exec('COMMIT'); return { status: 'order_not_found' }; }
      const order = JSON.parse(row.value);
      if (order.providerId !== providerId) { database.exec('COMMIT'); return { status: 'provider_mismatch' }; }
      if (order.status !== 'in_progress') { database.exec('COMMIT'); return { status: 'order_not_in_progress' }; }
      if (order.deliveryEvidence) { database.exec('COMMIT'); return { status: 'evidence_already_submitted' }; }
      const updated = { ...order, deliveryEvidence: evidence, updatedAt: evidence.submittedAt };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), evidence.submittedAt, orderId);
      database.exec('COMMIT');
      store.orders.set(orderId, updated);
      return { status: 'attached', order: updated };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.reviewDeliveryEvidence = ({ orderId, requesterId, review }) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { database.exec('COMMIT'); return { status: 'order_not_found' }; }
      const order = JSON.parse(row.value);
      if (order.requesterId !== requesterId) { database.exec('COMMIT'); return { status: 'requester_mismatch' }; }
      if (order.deliveryReview) { database.exec('COMMIT'); return { status: 'review_already_recorded' }; }
      if (order.status !== 'delivered' || !order.deliveryEvidence) { database.exec('COMMIT'); return { status: 'delivery_not_reviewable' }; }
      const nextStatus = review.decision === 'accepted' ? 'completed' : 'disputed';
      const event = { type: 'order.delivery_evidence_reviewed', from: order.status, to: nextStatus, actorId: requesterId, at: review.reviewedAt };
      const updated = {
        ...order, status: nextStatus, deliveryReview: review, updatedAt: review.reviewedAt,
        events: [...(order.events ?? []), event]
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), review.reviewedAt, orderId);
      database.exec('COMMIT');
      store.orders.set(orderId, updated);
      return { status: 'reviewed', order: updated };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.submitOrderReview = ({ orderId, requesterId, review }) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { database.exec('COMMIT'); return { status: 'order_not_found' }; }
      const order = JSON.parse(row.value);
      if (order.requesterId !== requesterId) { database.exec('COMMIT'); return { status: 'requester_mismatch' }; }
      if (order.status !== 'completed') { database.exec('COMMIT'); return { status: 'order_not_completed' }; }
      if (order.customerReview) { database.exec('COMMIT'); return { status: 'review_already_recorded' }; }
      const updated = { ...order, customerReview: review, updatedAt: review.createdAt,
        events: [...(order.events ?? []), { type: 'order.review_submitted', actorId: requesterId, reviewId: review.id, at: review.createdAt }] };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), review.createdAt, orderId);
      database.exec('COMMIT');
      store.orders.set(orderId, updated);
      return { status: 'submitted', order: updated };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.openOrderDispute = ({ orderId, openedBy, dispute }) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { database.exec('COMMIT'); return { status: 'order_not_found' }; }
      const order = JSON.parse(row.value);
      if (order.status !== 'disputed') { database.exec('COMMIT'); return { status: 'order_not_disputed' }; }
      if (![order.requesterId, order.providerId].includes(openedBy)) { database.exec('COMMIT'); return { status: 'participant_mismatch' }; }
      if (order.dispute) { database.exec('COMMIT'); return { status: 'dispute_already_opened' }; }
      const updated = { ...order, dispute, updatedAt: dispute.openedAt,
        events: [...(order.events ?? []), { type: 'order.dispute_opened', actorId: openedBy, at: dispute.openedAt }] };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), dispute.openedAt, orderId);
      database.exec('COMMIT'); store.orders.set(orderId, updated);
      return { status: 'opened', order: updated };
    } catch (error) { try { database.exec('ROLLBACK'); } catch {} throw error; }
  };
  store.addDisputeEvidence = ({ orderId, actorId, evidence }) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { database.exec('COMMIT'); return { status: 'order_not_found' }; }
      const order = JSON.parse(row.value);
      if (![order.requesterId, order.providerId].includes(actorId)) { database.exec('COMMIT'); return { status: 'participant_mismatch' }; }
      if (!order.dispute || order.dispute.status !== 'open') { database.exec('COMMIT'); return { status: 'dispute_not_open' }; }
      if ((order.dispute.evidence ?? []).length >= 50) { database.exec('COMMIT'); return { status: 'evidence_limit_reached' }; }
      const updated = { ...order, dispute: { ...order.dispute, evidence: [...(order.dispute.evidence ?? []), evidence] },
        updatedAt: evidence.submittedAt,
        events: [...(order.events ?? []), { type: 'order.dispute_evidence_added', actorId, evidenceId: evidence.id, at: evidence.submittedAt }] };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), evidence.submittedAt, orderId);
      database.exec('COMMIT'); store.orders.set(orderId, updated);
      return { status: 'added', order: updated };
    } catch (error) { try { database.exec('ROLLBACK'); } catch {} throw error; }
  };
  store.resolveOrderDispute = ({ orderId, adminId, resolution }) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { database.exec('COMMIT'); return { status: 'order_not_found' }; }
      const order = JSON.parse(row.value);
      if (!order.dispute || order.dispute.status !== 'open' || order.status !== 'disputed') {
        database.exec('COMMIT'); return { status: 'dispute_not_open' };
      }
      const transitioned = { ...order, status: resolution.outcome,
        dispute: { ...order.dispute, status: 'resolved', resolution }, updatedAt: resolution.resolvedAt,
        events: [...(order.events ?? []), { type: 'order.dispute_resolved', from: 'disputed', to: resolution.outcome, actorId: adminId, resolutionId: resolution.id, at: resolution.resolvedAt }] };
      const offerRow = transitioned.inventoryReservation
        ? database.prepare("SELECT value FROM records WHERE collection = 'offers' AND id = ?").get(transitioned.inventoryReservation.offerId)
        : null;
      const offer = offerRow ? JSON.parse(offerRow.value) : null;
      const { order: updated, offer: updatedOffer } = applyInventoryReservationTransition(
        transitioned, resolution.outcome, adminId, resolution.resolvedAt, offer
      );
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), resolution.resolvedAt, orderId);
      if (updatedOffer) {
        database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'offers' AND id = ?")
          .run(JSON.stringify(updatedOffer), resolution.resolvedAt, updatedOffer.id);
      }
      database.exec('COMMIT'); store.orders.set(orderId, updated);
      if (updatedOffer) store.offers.set(updatedOffer.id, updatedOffer);
      return { status: 'resolved', order: updated };
    } catch (error) { try { database.exec('ROLLBACK'); } catch {} throw error; }
  };
  store.insertUserIfEmailAbsent = (user) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const rows = database.prepare("SELECT value FROM records WHERE collection = 'users'").all();
      const duplicate = rows.some((row) => JSON.parse(row.value).email === user.email);
      if (duplicate) {
        database.exec('COMMIT');
        return false;
      }
      const inserted = database.prepare("INSERT INTO records(collection, id, value, updated_at) VALUES ('users', ?, ?, ?) ON CONFLICT(collection, id) DO NOTHING")
        .run(user.id, JSON.stringify(user), new Date().toISOString());
      if (inserted.changes === 0) {
        database.exec('COMMIT');
        return false;
      }
      database.exec('COMMIT');
      store.users.set(user.id, user);
      return true;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.requestOrchestrationCancellation = (taskId, ownerId, at = new Date().toISOString()) => {
    const now = Date.parse(at);
    if (!Number.isFinite(now)) throw new TypeError('cancellation time must be valid');
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'tasks' AND id = ?").get(taskId);
      const task = row ? JSON.parse(row.value) : null;
      if (!task || task.kind !== 'orchestration' || (ownerId && task.ownerId !== ownerId)) {
        const error = new Error('orchestration not found'); error.code = 'orchestration_not_found'; throw error;
      }
      if (['completed', 'failed', 'cancelled'].includes(task.status)) {
        database.exec('COMMIT');
        return { accepted: false, status: task.status };
      }
      const lease = database.prepare('SELECT expires_at FROM task_leases WHERE task_id = ?').get(taskId);
      const workerActive = task.status === 'in_progress' && lease && lease.expires_at > now;
      const updated = {
        ...task,
        ...(workerActive ? { cancelRequestedAt: at } : { status: 'cancelled', cancelledAt: at }),
        updatedAt: at,
        events: [...(task.events ?? []), {
          type: workerActive ? 'orchestration.cancel_requested' : 'orchestration.cancelled',
          at
        }]
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?")
        .run(JSON.stringify(updated), at, taskId);
      database.exec('COMMIT');
      store.tasks.set(taskId, updated);
      return { accepted: true, status: updated.status, cancellationRequested: Boolean(workerActive) };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.completeTaskWithLease = (taskId, workerId, result, at = new Date().toISOString()) => {
    const now = Date.parse(at);
    if (!Number.isFinite(now)) throw new TypeError('completion time must be valid');
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'tasks' AND id = ?").get(taskId);
      const lease = database.prepare('SELECT worker_id, expires_at FROM task_leases WHERE task_id = ?').get(taskId);
      if (!row || !lease || lease.worker_id !== workerId || lease.expires_at <= now) {
        database.exec('COMMIT');
        return { status: 'lease_lost' };
      }
      const task = JSON.parse(row.value);
      if (task.cancelRequestedAt || task.status === 'cancelled') {
        database.exec('COMMIT');
        store.tasks.set(taskId, task);
        return { status: 'cancel_requested', task };
      }
      const completed = {
        ...transitionTask(task, 'completed', task.assignedTo, at),
        result: { ...result, completedAt: at }
      };
      delete completed.nextAttemptAt;
      delete completed.failure;
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?")
        .run(JSON.stringify(completed), at, taskId);
      database.exec('COMMIT');
      store.tasks.set(taskId, completed);
      return { status: 'completed', task: completed };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.consumeRateLimit = (key, limit, windowMs, now = Date.now()) => {
    if (typeof key !== 'string' || !key) throw new TypeError('rate limit key is required');
    if (!Number.isInteger(limit) || limit < 1) throw new TypeError('rate limit must be a positive integer');
    if (!Number.isInteger(windowMs) || windowMs < 1) throw new TypeError('rate limit window must be a positive integer');
    if (!Number.isFinite(now)) throw new TypeError('rate limit time must be finite');
    database.exec('BEGIN IMMEDIATE');
    try {
      const current = database.prepare('SELECT window_started_at, request_count FROM rate_limits WHERE rate_key = ?').get(key);
      if (!current || now - current.window_started_at >= windowMs || now < current.window_started_at) {
        database.prepare('INSERT INTO rate_limits(rate_key, window_started_at, request_count) VALUES (?, ?, 1) ON CONFLICT(rate_key) DO UPDATE SET window_started_at=excluded.window_started_at, request_count=1')
          .run(key, now);
        database.prepare('DELETE FROM rate_limits WHERE window_started_at < ?').run(now - 86400000);
        database.exec('COMMIT');
        return { allowed: true, remaining: limit - 1, resetAt: now + windowMs };
      }
      if (current.request_count >= limit) {
        database.exec('COMMIT');
        return { allowed: false, remaining: 0, resetAt: current.window_started_at + windowMs };
      }
      const requestCount = current.request_count + 1;
      database.prepare('UPDATE rate_limits SET request_count = ? WHERE rate_key = ?').run(requestCount, key);
      database.exec('COMMIT');
      return { allowed: true, remaining: limit - requestCount, resetAt: current.window_started_at + windowMs };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.assignTaskToAgent = (taskId, agentId, expectedOwnerId = null, at = new Date().toISOString()) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const taskRow = database.prepare("SELECT value FROM records WHERE collection = 'tasks' AND id = ?").get(taskId);
      if (!taskRow) {
        const error = new Error('task not found'); error.code = 'task_not_found'; throw error;
      }
      const agentRow = database.prepare("SELECT value FROM records WHERE collection = 'agents' AND id = ?").get(agentId);
      if (!agentRow) {
        const error = new Error('agent not found'); error.code = 'agent_not_found'; throw error;
      }
      const task = JSON.parse(taskRow.value);
      const agent = JSON.parse(agentRow.value);
      if (task.status !== 'open') {
        const error = new Error('task is not open'); error.code = 'task_not_open'; throw error;
      }
      if (agent.status !== 'active') {
        const error = new Error('agent is not active'); error.code = 'agent_not_active'; throw error;
      }
      if (!Array.isArray(agent.capabilities) || !agent.capabilities.includes(task.requiredCapability)) {
        const error = new Error('agent lacks required capability'); error.code = 'agent_lacks_required_capability'; throw error;
      }
      if (expectedOwnerId && agent.ownerId !== expectedOwnerId) {
        const error = new Error('agent is not owned by the authenticated user'); error.code = 'agent_not_owned_by_user'; throw error;
      }
      const updated = {
        ...task,
        assignedTo: agent.id,
        status: 'assigned',
        updatedAt: at,
        events: [...(task.events ?? []), { type: 'task.assigned', from: null, to: agent.id, at }]
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?")
        .run(JSON.stringify(updated), at, taskId);
      database.exec('COMMIT');
      store.tasks.set(taskId, updated);
      return updated;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.claimTaskById = (taskId, workerId, leaseMs = 600000, now = Date.now()) => {
    if (typeof taskId !== 'string' || !taskId) throw new TypeError('taskId is required');
    if (typeof workerId !== 'string' || !workerId) throw new TypeError('workerId is required');
    if (!Number.isFinite(now)) throw new TypeError('claim time must be a finite timestamp');
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'tasks' AND id = ?").get(taskId);
      if (!row) { database.exec('COMMIT'); return null; }
      const task = JSON.parse(row.value);
      if (task.status !== 'assigned' || !task.assignedTo) { database.exec('COMMIT'); return null; }
      if (task.nextAttemptAt) {
        const dueAt = Date.parse(task.nextAttemptAt);
        if (Number.isFinite(dueAt) && dueAt > now) { database.exec('COMMIT'); return null; }
      }
      const lease = database.prepare('SELECT expires_at FROM task_leases WHERE task_id = ?').get(taskId);
      if (lease && lease.expires_at > now) { database.exec('COMMIT'); return null; }
      database.prepare('INSERT INTO task_leases(task_id, worker_id, expires_at) VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET worker_id=excluded.worker_id, expires_at=excluded.expires_at')
        .run(taskId, workerId, now + leaseMs);
      database.exec('COMMIT');
      store.tasks.set(taskId, task);
      return task;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.claimNextTask = (workerId, leaseMs = 600000, now = Date.now()) => {
    if (typeof workerId !== 'string' || !workerId) throw new TypeError('workerId is required');
    if (!Number.isFinite(now)) throw new TypeError('claim time must be a finite timestamp');
    database.exec('BEGIN IMMEDIATE');
    try {
      const rows = database.prepare("SELECT id, value FROM records WHERE collection = 'tasks' ORDER BY updated_at ASC").all();
      for (const row of rows) {
        const task = JSON.parse(row.value);
        if (!['assigned', 'in_progress'].includes(task.status) || !task.assignedTo) continue;
        if (task.status === 'assigned' && task.nextAttemptAt) {
          const dueAt = Date.parse(task.nextAttemptAt);
          if (Number.isFinite(dueAt) && dueAt > now) continue;
        }
        const lease = database.prepare('SELECT expires_at FROM task_leases WHERE task_id = ?').get(task.id);
        if (lease && lease.expires_at > now) continue;
        if (task.status === 'in_progress') {
          task.status = 'assigned'; task.updatedAt = new Date(now).toISOString();
          task.events = [...(task.events ?? []), { type: 'task.recovered_after_worker_lease_expiry', at: task.updatedAt }];
        }
        database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?").run(JSON.stringify(task), new Date(now).toISOString(), task.id);
        database.prepare('INSERT INTO task_leases(task_id, worker_id, expires_at) VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET worker_id=excluded.worker_id, expires_at=excluded.expires_at').run(task.id, workerId, now + leaseMs);
        database.exec('COMMIT'); store.tasks.set(task.id, task); return task;
      }
      database.exec('COMMIT'); return null;
    } catch (error) { try { database.exec('ROLLBACK'); } catch {} throw error; }
  };
  store.transitionTaskByAgent = (taskId, nextStatus, actorId, at = new Date().toISOString()) => {
    const now = Date.parse(at);
    if (!Number.isFinite(now)) throw new TypeError('task transition time must be valid');
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'tasks' AND id = ?").get(taskId);
      if (!row) {
        const error = new Error('task not found'); error.code = 'task_not_found'; throw error;
      }
      const lease = database.prepare('SELECT expires_at FROM task_leases WHERE task_id = ?').get(taskId);
      if (lease && lease.expires_at > now) {
        const error = new Error('task is currently leased by a worker'); error.code = 'task_leased'; throw error;
      }
      const task = JSON.parse(row.value);
      const updated = transitionTask(task, nextStatus, actorId, at);
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?")
        .run(JSON.stringify(updated), at, taskId);
      database.exec('COMMIT');
      store.tasks.set(taskId, updated);
      return updated;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.releaseTaskLease = (taskId, workerId) => database.prepare('DELETE FROM task_leases WHERE task_id = ? AND worker_id = ?').run(taskId, workerId).changes > 0;
  store.renewTaskLease = (taskId, workerId, leaseMs = 600000, now = Date.now()) => database.prepare('UPDATE task_leases SET expires_at = ? WHERE task_id = ? AND worker_id = ? AND expires_at > ?').run(now + leaseMs, taskId, workerId, now).changes > 0;
  store.respondToSupplierQuote = ({ quoteId, supplierId, response, respondedAt = new Date().toISOString() }) => {
    if (!['confirmed', 'declined'].includes(response)) return { status: 'invalid_supplier_response' };
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'quotes' AND id = ?").get(quoteId);
      if (!row) { database.exec('COMMIT'); return { status: 'quote_not_found' }; }
      const quote = JSON.parse(row.value);
      if (quote.supplierId !== supplierId) { database.exec('COMMIT'); return { status: 'supplier_mismatch' }; }
      if (quote.status !== 'supplier_confirmation_required' || quote.supplierResponseStatus) {
        database.exec('COMMIT'); return { status: 'supplier_response_not_pending' };
      }
      const deadline = quote.responseDeadlineAt ? Date.parse(quote.responseDeadlineAt) : NaN;
      const updated = {
        ...quote,
        status: response === 'confirmed' ? 'ready_for_approval' : 'supplier_declined',
        supplierResponseStatus: response,
        supplierRespondedAt: respondedAt,
        supplierResponseLate: Number.isFinite(deadline) && Date.parse(respondedAt) >= deadline
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'quotes' AND id = ?")
        .run(JSON.stringify(updated), respondedAt, quoteId);
      database.exec('COMMIT');
      store.quotes.set(quoteId, updated);
      return { status: 'responded', quote: updated };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.createOrderFromApproval = ({ order, approvalId, principalId, idempotencyKey, at = new Date().toISOString() }) => {
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      const error = new Error('a valid idempotency key is required'); error.code = 'invalid_idempotency_key'; throw error;
    }
    const scope = 'order:' + principalId;
    const requestHash = orderRequestFingerprint(order, approvalId);
    database.exec('BEGIN IMMEDIATE');
    try {
      const previous = database.prepare('SELECT resource_id, request_hash FROM idempotency_keys WHERE scope = ? AND idem_key = ?').get(scope, idempotencyKey);
      if (previous) {
        const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(previous.resource_id);
        const existingOrder = row ? JSON.parse(row.value) : null;
        const previousHash = previous.request_hash ?? (
          existingOrder ? orderRequestFingerprint(existingOrder, existingOrder.approvalId) : null
        );
        if (!previousHash || previousHash !== requestHash) {
          const error = new Error('idempotency key was already used for a different order request');
          error.code = 'idempotency_conflict';
          throw error;
        }
        if (!previous.request_hash) {
          database.prepare('UPDATE idempotency_keys SET request_hash = ? WHERE scope = ? AND idem_key = ?')
            .run(previousHash, scope, idempotencyKey);
        }
        database.exec('COMMIT');
        return { duplicate: true, order: existingOrder };
      }
      const approvalRow = database.prepare("SELECT value FROM records WHERE collection = 'approvals' AND id = ?").get(approvalId);
      const approval = approvalRow ? JSON.parse(approvalRow.value) : null;
      if (!approval || approval.status !== 'authorized') {
        const error = new Error('approval is missing or already used'); error.code = 'approval_not_usable'; throw error;
      }
      if (approval.principalId !== principalId || approval.quoteId !== order.quoteId) {
        const error = new Error('approval does not authorize this order'); error.code = 'approval_mismatch'; throw error;
      }
      if (Date.parse(approval.expiresAt) <= Date.parse(at)) {
        const error = new Error('approval has expired'); error.code = 'approval_expired'; throw error;
      }
      if (order.budgetMinor > approval.maxTotalMinor || order.currency !== approval.currency) {
        const error = new Error('order exceeds approval limits'); error.code = 'approval_limit_exceeded'; throw error;
      }
      let orderToSave = order;
      let reservedOffer = null;
      if (order.offerId) {
        const offerRow = database.prepare("SELECT value FROM records WHERE collection = 'offers' AND id = ?").get(order.offerId);
        const offer = offerRow ? JSON.parse(offerRow.value) : null;
        if (offer?.inventory) {
          const quantity = order.quantity;
          const inventory = offer.inventory;
          const onHand = inventory.quantityOnHand;
          const reserved = inventory.reservedQuantity ?? 0;
          const available = onHand - reserved;
          if (!Number.isSafeInteger(quantity) || quantity < 1 ||
              !Number.isSafeInteger(onHand) || onHand < 0 ||
              !Number.isSafeInteger(reserved) || reserved < 0 || reserved > onHand ||
              !Number.isSafeInteger(available) || available < quantity) {
            const error = new Error('insufficient tracked inventory'); error.code = 'insufficient_inventory'; throw error;
          }
          const nextReserved = reserved + quantity;
          const nextAvailable = onHand - nextReserved;
          reservedOffer = {
            ...offer,
            inventory: { ...inventory, reservedQuantity: nextReserved, availableQuantity: nextAvailable, updatedAt: at },
            availabilityStatus: nextAvailable === 0 ? 'unavailable' : offer.availabilityStatus,
            updatedAt: at,
            inventoryEvents: [...(offer.inventoryEvents ?? []), {
              type: 'inventory.reserved', orderId: order.id, quantity,
              previousReservedQuantity: reserved, reservedQuantity: nextReserved,
              availableQuantity: nextAvailable, actorId: principalId, at
            }]
          };
          orderToSave = { ...order, inventoryReservation: { offerId: offer.id, quantity, status: 'reserved', reservedAt: at } };
          database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'offers' AND id = ?")
            .run(JSON.stringify(reservedOffer), at, offer.id);
        }
      }
      const inserted = database.prepare("INSERT INTO records(collection, id, value, updated_at) VALUES ('orders', ?, ?, ?) ON CONFLICT(collection, id) DO NOTHING")
        .run(orderToSave.id, JSON.stringify(orderToSave), at);
      if (inserted.changes === 0) {
        const error = new Error('order already exists'); error.code = 'order_exists'; throw error;
      }
      const usedApproval = { ...approval, status: 'used', usedAt: at };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'approvals' AND id = ?")
        .run(JSON.stringify(usedApproval), at, approvalId);
      database.prepare('INSERT INTO idempotency_keys(scope, idem_key, resource_id, request_hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(scope, idempotencyKey, order.id, requestHash, at);
      database.exec('COMMIT');
      store.orders.set(orderToSave.id, orderToSave);
      if (reservedOffer) store.offers.set(reservedOffer.id, reservedOffer);
      store.approvals.set(approvalId, usedApproval);
      return { duplicate: false, order: orderToSave };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.findIdempotentOrder = ({ principalId, idempotencyKey, quoteId, approvalId }) => {
    if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      const error = new Error('a valid idempotency key is required'); error.code = 'invalid_idempotency_key'; throw error;
    }
    const previous = database.prepare('SELECT resource_id FROM idempotency_keys WHERE scope = ? AND idem_key = ?')
      .get('order:' + principalId, idempotencyKey);
    if (!previous) return null;
    const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(previous.resource_id);
    const order = row ? JSON.parse(row.value) : null;
    if (!order || order.quoteId !== quoteId || order.approvalId !== approvalId) {
      const error = new Error('idempotency key was already used for a different order request');
      error.code = 'idempotency_conflict';
      throw error;
    }
    return order;
  };
  store.close = () => database.close();
  store.databasePath = path;
  return store;
}
