import { createServer } from 'node:http';
import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createAgent, findAgents, createListing, searchListings, createOrder, calculateCommission, createTask, assignTask, transitionTask, createOffer, searchOffers, createQuote, createApproval, createAgentManifest } from '../../../packages/core/src/index.js';
import { createStore } from './store.js';
import { normalizeEmail, hashPassword, verifyPassword, issueToken, verifyToken } from './auth.js';
import { runTaskWithModel } from './model-client.js';
import { runAssignedTasks } from './worker.js';
import { ORCHESTRATION_AGENT_ID, ORCHESTRATION_ROLES, createOrchestrationTask } from './orchestration-runner.js';

const SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'content-security-policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'"
});

function send(response, status, body, extraHeaders = {}) {
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders
  });
  response.end(JSON.stringify(body));
}
function rateLimitKey(request, scope, identity = '') {
  const directIp = request.socket.remoteAddress ?? 'unknown';
  const forwarded = process.env.BROKER_TRUST_PROXY === 'true'
    ? request.headers['x-forwarded-for']
    : null;
  const clientIp = typeof forwarded === 'string' && forwarded.trim()
    ? forwarded.split(',')[0].trim()
    : directIp;
  return createHash('sha256').update(scope + '|' + clientIp + '|' + identity).digest('hex');
}
function enforceRateLimit(store, request, response, scope, limit, windowMs, identity = '') {
  if (typeof store.consumeRateLimit !== 'function') return false;
  const result = store.consumeRateLimit(rateLimitKey(request, scope, identity), limit, windowMs);
  if (result.allowed) return false;
  const retryAfterSeconds = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000));
  send(response, 429, { error: 'rate_limit_exceeded', retryAfterSeconds }, { 'retry-after': String(retryAfterSeconds) });
  return true;
}
function enforceIdentityRateLimit(store, response, scope, identity, limit, windowMs) {
  if (typeof store.consumeRateLimit !== 'function') return false;
  const key = createHash('sha256').update(scope + '|' + identity).digest('hex');
  const result = store.consumeRateLimit(key, limit, windowMs);
  if (result.allowed) return false;
  const retryAfterSeconds = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000));
  send(response, 429, { error: 'rate_limit_exceeded', retryAfterSeconds }, { 'retry-after': String(retryAfterSeconds) });
  return true;
}
function accrueCompletedOrderCommission(store, order) {
  if (order?.status !== 'completed') return null;
  if (typeof store.accrueOrderCommission !== 'function') return 'unavailable';
  return store.accrueOrderCommission({ orderId: order.id }).status;
}

function recordAudit(store, request, action, entityType, entityId, details = {}) {
  const id = randomUUID();
  store.audit.set(id, { id, userId: request.user?.id ?? null, action, entityType, entityId, details, createdAt: new Date().toISOString() });
}
async function readJson(request) {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    if (Buffer.byteLength(raw, 'utf8') > 1_000_000) {
      const error = new Error('request body too large');
      error.statusCode = 413;
      throw error;
    }
  }
  return raw ? JSON.parse(raw) : {};
}
export function createApiServer({ store = createStore(), requireAuth = false, authSecret = process.env.BROKER_AUTH_SECRET, modelRunner = runTaskWithModel, supplierResponseSlaMs = Number(process.env.BROKER_SUPPLIER_RESPONSE_SLA_MS ?? 24 * 60 * 60 * 1000), supplierConnectorRegistry = null } = {}) {
  if (!Number.isSafeInteger(supplierResponseSlaMs) || supplierResponseSlaMs < 60_000 || supplierResponseSlaMs > 30 * 24 * 60 * 60 * 1000) {
    throw new TypeError('supplierResponseSlaMs must be an integer from 60000 to 2592000000');
  }
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    try {
      store.refresh?.('agents', 'listings', 'orders', 'tasks', 'users', 'audit', 'suppliers', 'offers', 'quotes', 'approvals');
      const staticFiles = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'] };
      if (request.method === 'GET' && staticFiles[url.pathname]) {
        const [file, contentType] = staticFiles[url.pathname];
        const content = await readFile(new URL(`../../web/public/${file}`, import.meta.url));
        response.writeHead(200, { ...SECURITY_HEADERS, 'content-type': contentType, 'cache-control': 'no-cache' });
        response.end(content);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/health') return send(response, 200, {
        status: 'ok',
        service: 'broker-api',
        workers: store.getWorkerHealth?.() ?? { activeCount: 0, staleCount: 0, lastHeartbeatAt: null, staleAfterMs: 30000 }
      });
      if (request.method === 'GET' && url.pathname === '/api/v1/meta') return send(response, 200, { name: 'BROKER', version: '0.1.0', status: 'mvp-foundation' });
      if (request.method === 'GET' && url.pathname === '/api/v1/supplier-connectors') {
        if (supplierConnectorRegistry && typeof supplierConnectorRegistry.list !== 'function') {
          return send(response, 503, { error: 'supplier_connector_discovery_unavailable' });
        }
        const connectors = supplierConnectorRegistry?.list() ?? [];
        return send(response, 200, { protocol: 'broker-supplier/1', connectors });
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/auth/register') {
        const body = await readJson(request);
        const email = normalizeEmail(body.email);
        if (enforceRateLimit(store, request, response, 'auth-register', 5, 60 * 60 * 1000)) return;
        if ([...store.users.values()].some((user) => user.email === email)) return send(response, 409, { error: 'email_already_registered' });
        const configuredAdminEmail = process.env.BROKER_ADMIN_EMAIL ? normalizeEmail(process.env.BROKER_ADMIN_EMAIL) : '';
        const expectedBootstrapToken = Buffer.from(process.env.BROKER_ADMIN_BOOTSTRAP_TOKEN ?? '', 'utf8');
        const suppliedBootstrapToken = Buffer.from(typeof body.adminBootstrapToken === 'string' ? body.adminBootstrapToken : '', 'utf8');
        const hasValidBootstrapToken = expectedBootstrapToken.length >= 32
          && suppliedBootstrapToken.length === expectedBootstrapToken.length
          && timingSafeEqual(suppliedBootstrapToken, expectedBootstrapToken);
        const isAdminBootstrap = Boolean(configuredAdminEmail)
          && email === configuredAdminEmail
          && hasValidBootstrapToken;
        if (configuredAdminEmail && email === configuredAdminEmail && !hasValidBootstrapToken) {
          return send(response, 403, { error: 'admin_bootstrap_token_required' });
        }
        const user = { id: randomUUID(), email, passwordHash: hashPassword(body.password), role: isAdminBootstrap ? 'admin' : 'member', createdAt: new Date().toISOString() };
        const inserted = store.insertUserIfEmailAbsent
          ? store.insertUserIfEmailAbsent(user)
          : (! [...store.users.values()].some((item) => item.email === email) && (store.users.set(user.id, user), true));
        if (!inserted) return send(response, 409, { error: 'email_already_registered' });
        request.user = user;
        recordAudit(store, request, 'account.registered', 'user', user.id);
        return send(response, 201, { user: { id: user.id, email: user.email, role: user.role }, token: issueToken(user, authSecret) });
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/auth/login') {
        const body = await readJson(request);
        const email = normalizeEmail(body.email);
        if (enforceRateLimit(store, request, response, 'auth-login-ip', 20, 15 * 60 * 1000)) return;
        if (enforceRateLimit(store, request, response, 'auth-login-pair', 8, 15 * 60 * 1000, email)) return;
        const user = [...store.users.values()].find((item) => item.email === email);
        if (!user || !verifyPassword(body.password, user.passwordHash)) return send(response, 401, { error: 'invalid_credentials' });
        return send(response, 200, { user: { id: user.id, email: user.email, role: user.role }, token: issueToken(user, authSecret) });
      }
      if (url.pathname.startsWith('/api/v1/')) {
        const header = request.headers.authorization ?? '';
        const hasBearerToken = header.startsWith('Bearer ');
        const token = hasBearerToken ? header.slice(7) : '';
        const claims = hasBearerToken ? verifyToken(token, authSecret) : null;
        const user = claims ? store.users.get(claims.sub) : null;
        if (user) request.user = user;
        if (requireAuth && !request.user) return send(response, 401, { error: 'authentication_required' });
        if (hasBearerToken && !request.user) return send(response, 401, { error: 'authentication_required' });
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/auth/me') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        return send(response, 200, { id: request.user.id, email: request.user.email, role: request.user.role });
      }
      const commissionAccrualRetryMatch = url.pathname.match(/^\/api\/v1\/admin\/ledger\/accruals\/([^/]+)$/);
      if (request.method === 'POST' && commissionAccrualRetryMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        if (request.user.role !== 'admin') return send(response, 403, { error: 'admin_required' });
        let orderId;
        try {
          orderId = decodeURIComponent(commissionAccrualRetryMatch[1]);
        } catch {
          return send(response, 400, { error: 'invalid_order_id_encoding' });
        }
        if (!orderId || orderId.includes('/') || orderId.includes(String.fromCharCode(92)) ||
            [...orderId].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
          return send(response, 400, { error: 'invalid_order_id' });
        }
        const order = store.orders.get(orderId);
        if (!order) return send(response, 404, { error: 'order_not_found' });
        if (order.status !== 'completed') return send(response, 409, { error: 'order_not_completed' });
        const result = store.accrueOrderCommission?.({ orderId });
        if (!result) return send(response, 501, { error: 'commission_accrual_unavailable' });
        if (result.status === 'invalid_order_amount' || result.status === 'referral_beneficiary_required') {
          return send(response, 422, { error: result.status });
        }
        if (!['accrued', 'already_accrued'].includes(result.status)) {
          return send(response, 409, { error: result.status });
        }
        recordAudit(store, request, 'commission_ledger.accrual_retried', 'order', orderId, {
          status: result.status, entryId: result.entry?.id ?? null
        });
        return send(response, result.status === 'accrued' ? 201 : 200, result);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/admin/ledger/reconciliation') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        if (request.user.role !== 'admin') return send(response, 403, { error: 'admin_required' });
        const result = store.reconcileCommissionLedger?.();
        if (!result) return send(response, 501, { error: 'commission_reconciliation_unavailable' });
        recordAudit(store, request, 'commission_ledger.reconciled', 'commission_ledger', 'all', {
          status: result.status, summary: result.summary
        });
        return send(response, 200, result);
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/admin/ledger/adjustments') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        if (request.user.role !== 'admin') return send(response, 403, { error: 'admin_required' });
        const body = await readJson(request);
        const result = store.appendCommissionAdjustment({
          orderId: body.orderId,
          idempotencyKey: request.headers['idempotency-key'] ?? body.idempotencyKey,
          platformFeeDeltaMinor: body.platformFeeDeltaMinor,
          referralFeeDeltaMinor: body.referralFeeDeltaMinor,
          providerNetDeltaMinor: body.providerNetDeltaMinor,
          reason: body.reason,
          adminId: request.user.id
        });
        if (result.status === 'recorded') return send(response, 201, result.entry);
        if (result.status === 'already_recorded') return send(response, 200, result.entry);
        if (result.status === 'accrual_not_found') return send(response, 404, { error: result.status });
        if (result.status === 'idempotency_conflict' || result.status === 'adjustment_would_make_balance_negative') {
          return send(response, 409, { error: result.status });
        }
        return send(response, 422, { error: result.status });
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/admin/ledger') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        if (request.user.role !== 'admin') return send(response, 403, { error: 'admin_required' });
        const parsedLimit = Number(url.searchParams.get('limit') ?? 50);
        const parsedOffset = Number(url.searchParams.get('offset') ?? 0);
        if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100 ||
            !Number.isInteger(parsedOffset) || parsedOffset < 0) {
          return send(response, 422, { error: 'invalid_pagination' });
        }
        store.refresh?.('ledger');
        const entries = [...store.ledger.values()]
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
        return send(response, 200, {
          entries: entries.slice(parsedOffset, parsedOffset + parsedLimit),
          pagination: { limit: parsedLimit, offset: parsedOffset, total: entries.length }
        });
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/audit') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const isAdmin = request.user.role === 'admin';
        const events = [...store.audit.values()]
          .filter((event) => isAdmin || event.userId === request.user.id)
          .slice(-200)
          .reverse();
        return send(response, 200, events);
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/suppliers') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const ownerId = request.user?.id ?? (typeof body.ownerId === 'string' ? body.ownerId.trim() : '');
        if (!ownerId) return send(response, 400, { error: 'supplier_owner_required' });
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const category = typeof body.category === 'string' ? body.category.trim() : '';
        if (!name || !category) return send(response, 422, { error: 'invalid_supplier', message: 'name and category are required' });
        if (request.user && body.ownerId && body.ownerId !== request.user.id) return send(response, 403, { error: 'supplier_owner_mismatch' });
        const supplier = {
          id: body.id ?? randomUUID(), ownerId, name, category,
          description: typeof body.description === 'string' ? body.description.trim() : '',
          countryCode: typeof body.countryCode === 'string' ? body.countryCode.toUpperCase() : null,
          serviceAreas: Array.isArray(body.serviceAreas) ? [...new Set(body.serviceAreas.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))] : [],
          languages: Array.isArray(body.languages) ? [...new Set(body.languages.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))] : [],
          verificationStatus: 'unverified', status: 'pending_review',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
        };
        if (supplier.countryCode && !/^[A-Z]{2}$/.test(supplier.countryCode)) return send(response, 422, { error: 'invalid_supplier_country' });
        if (store.insertUnique && !store.insertUnique('suppliers', supplier.id, supplier)) return send(response, 409, { error: 'supplier_exists' });
        if (!store.insertUnique) {
          if (store.suppliers.has(supplier.id)) return send(response, 409, { error: 'supplier_exists' });
          store.suppliers.set(supplier.id, supplier);
        }
        recordAudit(store, request, 'supplier.applied', 'supplier', supplier.id, { category: supplier.category });
        return send(response, 201, supplier);
      }
      const supplierVerifyMatch = url.pathname.match(/^\/api\/v1\/suppliers\/([^/]+)\/verify$/);
      if (request.method === 'POST' && supplierVerifyMatch) {
        if (!request.user || request.user.role !== 'admin') return send(response, 403, { error: 'admin_required' });
        const supplier = store.suppliers.get(supplierVerifyMatch[1]);
        if (!supplier) return send(response, 404, { error: 'supplier_not_found' });
        const verified = {
          ...supplier, verificationStatus: 'verified', status: 'active',
          verifiedAt: new Date().toISOString(), verifiedBy: request.user.id,
          updatedAt: new Date().toISOString()
        };
        store.suppliers.set(verified.id, verified);
        recordAudit(store, request, 'supplier.verified', 'supplier', verified.id);
        return send(response, 200, verified);
      }
      const supplierReviewsMatch = url.pathname.match(/^\/api\/v1\/suppliers\/([^/]+)\/reviews$/);
      if (request.method === 'GET' && supplierReviewsMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const supplier = store.suppliers.get(supplierReviewsMatch[1]);
        if (!supplier) return send(response, 404, { error: 'supplier_not_found' });
        const canViewUnlisted = request.user.role === 'admin' || supplier.ownerId === request.user.id;
        if (supplier.status !== 'active' && !canViewUnlisted) return send(response, 404, { error: 'supplier_not_found' });
        const parsedLimit = Number(url.searchParams.get('limit') ?? 20);
        const parsedOffset = Number(url.searchParams.get('offset') ?? 0);
        if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50
            || !Number.isInteger(parsedOffset) || parsedOffset < 0) {
          return send(response, 422, { error: 'invalid_pagination' });
        }
        const reviews = [...store.orders.values()]
          .filter((order) => order.providerId === supplier.id && order.status === 'completed' && order.customerReview)
          .sort((a, b) => Date.parse(b.customerReview.createdAt) - Date.parse(a.customerReview.createdAt));
        return send(response, 200, {
          supplierId: supplier.id,
          ratingCount: reviews.length,
          ratingAverage: reviews.length
            ? Math.round((reviews.reduce((sum, order) => sum + order.customerReview.rating, 0) / reviews.length) * 100) / 100
            : null,
          reviews: reviews.slice(parsedOffset, parsedOffset + parsedLimit).map((order) => ({
            rating: order.customerReview.rating,
            comment: order.customerReview.comment,
            createdAt: order.customerReview.createdAt,
            verifiedPurchase: true
          })),
          pagination: { limit: parsedLimit, offset: parsedOffset, total: reviews.length }
        });
      }
      const supplierScorecardMatch = url.pathname.match(/^\/api\/v1\/suppliers\/([^/]+)\/scorecard$/);
      if (request.method === 'GET' && supplierScorecardMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const supplier = store.suppliers.get(supplierScorecardMatch[1]);
        if (!supplier) return send(response, 404, { error: 'supplier_not_found' });
        if (supplier.ownerId !== request.user.id && request.user.role !== 'admin') {
          return send(response, 404, { error: 'supplier_not_found' });
        }
        const supplierQuotes = [...store.quotes.values()].filter((quote) => quote.supplierId === supplier.id);
        const responseRequiredQuotes = supplierQuotes.filter((quote) =>
          quote.status === 'supplier_confirmation_required' ||
          Boolean(quote.responseDeadlineAt) ||
          ['confirmed', 'declined'].includes(quote.supplierResponseStatus)
        );
        const respondedQuotes = responseRequiredQuotes.filter((quote) =>
          ['confirmed', 'declined'].includes(quote.supplierResponseStatus) &&
          Number.isFinite(Date.parse(quote.supplierRespondedAt))
        );
        const responseDurations = respondedQuotes
          .map((quote) => Date.parse(quote.supplierRespondedAt) - Date.parse(quote.createdAt))
          .filter((duration) => Number.isFinite(duration) && duration >= 0);
        const onTimeResponses = respondedQuotes.filter((quote) => {
          const deadline = Date.parse(quote.responseDeadlineAt);
          return Number.isFinite(deadline) && Date.parse(quote.supplierRespondedAt) <= deadline;
        }).length;
        const overduePending = responseRequiredQuotes.filter((quote) =>
          quote.status === 'supplier_confirmation_required' &&
          Number.isFinite(Date.parse(quote.responseDeadlineAt)) &&
          Date.now() >= Date.parse(quote.responseDeadlineAt)
        ).length;
        const offers = [...store.offers.values()].filter((offer) => offer.supplierId === supplier.id);
        const scorecardNow = Date.now();
        const inventoryTrackedOffers = offers.filter((offer) => {
          const updatedAt = Date.parse(offer.inventory?.updatedAt);
          return Number.isFinite(updatedAt) && updatedAt <= scorecardNow;
        });
        const latestInventoryUpdateAt = inventoryTrackedOffers
          .map((offer) => offer.inventory.updatedAt)
          .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
        const inventoryAgeMs = latestInventoryUpdateAt
          ? scorecardNow - Date.parse(latestInventoryUpdateAt)
          : null;
        return send(response, 200, {
          supplierId: supplier.id,
          response: {
            requestsTotal: responseRequiredQuotes.length,
            respondedCount: respondedQuotes.length,
            pendingCount: responseRequiredQuotes.filter((quote) => quote.status === 'supplier_confirmation_required' && !quote.supplierResponseStatus).length,
            overduePendingCount: overduePending,
            onTimeResponseCount: onTimeResponses,
            onTimeResponseRate: respondedQuotes.length ? Math.round(onTimeResponses / respondedQuotes.length * 10000) / 100 : null,
            averageResponseTimeMs: responseDurations.length
              ? Math.round(responseDurations.reduce((sum, duration) => sum + duration, 0) / responseDurations.length)
              : null
          },
          inventory: {
            offersTotal: offers.length,
            offersWithInventoryUpdate: inventoryTrackedOffers.length,
            inventoryUpdateCoverageRate: offers.length
              ? Math.round(inventoryTrackedOffers.length / offers.length * 10000) / 100
              : null,
            latestInventoryUpdateAt,
            inventoryAgeMs
          },
          limitations: ['Inventory accuracy cannot be measured without independent stock verification.']
        });
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/suppliers') {
        const category = url.searchParams.get('category');
        const countryCode = url.searchParams.get('countryCode')?.toUpperCase();
        const query = (url.searchParams.get('q') ?? '').trim().toLowerCase();
        const rows = [...store.suppliers.values()].filter((supplier) => {
          const publicVerified = supplier.status === 'active' && supplier.verificationStatus === 'verified';
          const canViewUnlisted = request.user?.role === 'admin' || request.user?.id === supplier.ownerId;
          return (publicVerified || canViewUnlisted) &&
            (!category || supplier.category.toLowerCase() === category.toLowerCase()) &&
            (!countryCode || supplier.countryCode === countryCode) &&
            (!query || (supplier.name + ' ' + supplier.description + ' ' + supplier.category).toLowerCase().includes(query));
        });
        return send(response, 200, rows.map((supplier) => {
          const ratings = [...store.orders.values()]
            .filter((order) => order.providerId === supplier.id && order.status === 'completed' && order.customerReview)
            .map((order) => order.customerReview.rating);
          return {
            id: supplier.id,
            name: supplier.name,
            category: supplier.category,
            description: supplier.description ?? '',
            countryCode: supplier.countryCode ?? null,
            serviceAreas: supplier.serviceAreas ?? [],
            languages: supplier.languages ?? [],
            verificationStatus: supplier.verificationStatus,
            status: supplier.status,
            createdAt: supplier.createdAt ?? null,
            updatedAt: supplier.updatedAt ?? null,
            verifiedAt: supplier.verifiedAt ?? null,
            ratingAverage: ratings.length ? Math.round((ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length) * 100) / 100 : null,
            ratingCount: ratings.length
          };
        }));
      }
      const supplierProfileMatch = url.pathname.match(/^\/api\/v1\/suppliers\/([^/]+)$/);
      if (request.method === 'GET' && supplierProfileMatch) {
        const supplier = store.suppliers.get(supplierProfileMatch[1]);
        if (!supplier) return send(response, 404, { error: 'supplier_not_found' });
        const publicVerified = supplier.status === 'active' && supplier.verificationStatus === 'verified';
        const canViewUnlisted = request.user?.role === 'admin' || request.user?.id === supplier.ownerId;
        if (!publicVerified && !canViewUnlisted) return send(response, 404, { error: 'supplier_not_found' });
        const ratings = [...store.orders.values()]
          .filter((order) => order.providerId === supplier.id && order.status === 'completed' && order.customerReview)
          .map((order) => order.customerReview.rating);
        return send(response, 200, {
          id: supplier.id,
          name: supplier.name,
          category: supplier.category,
          description: supplier.description ?? '',
          countryCode: supplier.countryCode ?? null,
          serviceAreas: supplier.serviceAreas ?? [],
          languages: supplier.languages ?? [],
          verificationStatus: supplier.verificationStatus,
          status: supplier.status,
          createdAt: supplier.createdAt ?? null,
          updatedAt: supplier.updatedAt ?? null,
          verifiedAt: supplier.verifiedAt ?? null,
          ratingAverage: ratings.length ? Math.round((ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length) * 100) / 100 : null,
          ratingCount: ratings.length
        });
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/offers') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const supplier = store.suppliers.get(body.supplierId);
        if (!supplier) return send(response, 404, { error: 'supplier_not_found' });
        if (request.user && supplier.ownerId !== request.user.id) return send(response, 403, { error: 'supplier_not_owned_by_user' });
        if (body.status && body.status !== 'draft') return send(response, 403, { error: 'offer_must_start_as_draft' });
        const offer = createOffer({ ...body, id: body.id ?? randomUUID(), status: 'draft' });
        const inserted = store.insertUnique
          ? store.insertUnique('offers', offer.id, offer)
          : !store.offers.has(offer.id) && (store.offers.set(offer.id, offer), true);
        if (!inserted) return send(response, 409, { error: 'offer_exists' });
        recordAudit(store, request, 'offer.created', 'offer', offer.id, { supplierId: offer.supplierId, offerType: offer.offerType });
        return send(response, 201, offer);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/offers') {
        const max = url.searchParams.get('maxPriceMinor');
        const mine = url.searchParams.get('mine') === 'true';
        if (mine && !request.user) return send(response, 401, { error: 'authentication_required' });
        const results = mine
          ? [...store.offers.values()].filter((offer) => store.suppliers.get(offer.supplierId)?.ownerId === request.user.id)
          : searchOffers([...store.offers.values()], {
              query: url.searchParams.get('q') ?? undefined,
              category: url.searchParams.get('category') ?? undefined,
              offerType: url.searchParams.get('offerType') ?? undefined,
              currency: url.searchParams.get('currency') ?? undefined,
              maxPriceMinor: max === null ? undefined : Number(max),
              fulfillmentType: url.searchParams.get('fulfillmentType') ?? undefined,
              availabilityStatus: url.searchParams.get('availabilityStatus') ?? undefined,
              serviceArea: url.searchParams.get('serviceArea') ?? undefined,
              shippingCountry: url.searchParams.get('shippingCountry') ?? undefined
            });
        return send(response, 200, results);
      }
      const offerInventoryMatch = url.pathname.match(/^\/api\/v1\/offers\/([^/]+)\/inventory$/);
      if (request.method === 'PATCH' && offerInventoryMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const offer = store.offers.get(offerInventoryMatch[1]);
        if (!offer) return send(response, 404, { error: 'offer_not_found' });
        const supplier = store.suppliers.get(offer.supplierId);
        if (!supplier) return send(response, 409, { error: 'supplier_not_found' });
        if (supplier.ownerId !== request.user.id) return send(response, 403, { error: 'supplier_not_owned_by_user' });
        const body = await readJson(request);
        const fields = Object.keys(body);
        if (!fields.length || fields.some((field) => !['quantityOnHand', 'reorderThreshold'].includes(field))
            || !Number.isSafeInteger(body.quantityOnHand) || body.quantityOnHand < 0
            || (body.reorderThreshold !== undefined && (!Number.isSafeInteger(body.reorderThreshold) || body.reorderThreshold < 0))) {
          return send(response, 422, { error: 'invalid_inventory_update' });
        }
        const result = store.updateOfferInventory({
          offerId: offer.id,
          inventory: {
            quantityOnHand: body.quantityOnHand,
            ...(body.reorderThreshold === undefined ? {} : { reorderThreshold: body.reorderThreshold }),
            updatedBy: request.user.id
          }
        });
        if (result.status === 'below_reserved_quantity') return send(response, 409, { error: 'quantity_below_reserved' });
        if (result.status !== 'updated') return send(response, 404, { error: 'offer_not_found' });
        recordAudit(store, request, 'offer.inventory_updated', 'offer', offer.id, {
          quantityOnHand: result.offer.inventory.quantityOnHand,
          availableQuantity: result.offer.inventory.availableQuantity,
          reorderThreshold: result.offer.inventory.reorderThreshold
        });
        return send(response, 200, result.offer.inventory);
      }
      const offerManageMatch = url.pathname.match(/^\/api\/v1\/offers\/([^/]+)$/);
      if (request.method === 'PATCH' && offerManageMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const offer = store.offers.get(offerManageMatch[1]);
        if (!offer) return send(response, 404, { error: 'offer_not_found' });
        const supplier = store.suppliers.get(offer.supplierId);
        if (!supplier) return send(response, 409, { error: 'supplier_not_found' });
        if (supplier.ownerId !== request.user.id) return send(response, 403, { error: 'supplier_not_owned_by_user' });
        const body = await readJson(request);
        const editable = new Set([
          'title', 'description', 'category', 'offerType', 'priceMinor', 'currency',
          'availabilityStatus', 'fulfillmentType', 'serviceAreas', 'shippingCountries',
          'estimatedLeadTime', 'priceValidUntil', 'terms', 'returnPolicy', 'status'
        ]);
        const fields = Object.keys(body);
        if (!fields.length || fields.some((field) => !editable.has(field))) {
          return send(response, 422, { error: 'invalid_offer_update_fields' });
        }
        if (body.status !== undefined && !['draft', 'published', 'paused'].includes(body.status)) {
          return send(response, 422, { error: 'invalid_offer_status' });
        }
        const nextStatus = body.status ?? offer.status;
        if (nextStatus === 'published' && (supplier.verificationStatus !== 'verified' || supplier.status !== 'active')) {
          return send(response, 409, { error: 'supplier_verification_required' });
        }
        const updated = {
          ...createOffer({ ...offer, ...body, id: offer.id, supplierId: offer.supplierId, status: nextStatus, createdAt: offer.createdAt }),
          updatedAt: new Date().toISOString()
        };
        store.offers.set(updated.id, updated);
        recordAudit(store, request, 'offer.updated', 'offer', updated.id, {
          supplierId: supplier.id, changedFields: fields.filter((field) => field !== 'status'),
          previousStatus: offer.status, status: updated.status
        });
        return send(response, 200, updated);
      }
      const offerStatusMatch = url.pathname.match(/^\/api\/v1\/offers\/([^/]+)\/publish$/);
      if (request.method === 'POST' && offerStatusMatch) {
        const offer = store.offers.get(offerStatusMatch[1]);
        if (!offer) return send(response, 404, { error: 'offer_not_found' });
        const supplier = store.suppliers.get(offer.supplierId);
        if (!supplier) return send(response, 409, { error: 'supplier_not_found' });
        if (!request.user || supplier.ownerId !== request.user.id) return send(response, 403, { error: 'supplier_not_owned_by_user' });
        if (supplier.verificationStatus !== 'verified' || supplier.status !== 'active') return send(response, 409, { error: 'supplier_verification_required' });
        const published = { ...offer, status: 'published', updatedAt: new Date().toISOString() };
        store.offers.set(published.id, published);
        recordAudit(store, request, 'offer.published', 'offer', published.id, { supplierId: supplier.id });
        return send(response, 200, published);
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/agents') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        if (body.id === ORCHESTRATION_AGENT_ID) return send(response, 400, { error: 'reserved_agent_id' });
        const agent = createAgent({ ...body, ownerId: request.user?.id ?? body.ownerId, id: body.id ?? randomUUID() });
        const agentInserted = store.insertUnique
          ? store.insertUnique('agents', agent.id, agent)
          : !store.agents.has(agent.id) && (store.agents.set(agent.id, agent), true);
        if (!agentInserted) return send(response, 409, { error: 'agent_exists' });
        recordAudit(store, request, 'agent.created', 'agent', agent.id, { capabilities: agent.capabilities });
        return send(response, 201, agent);
      }
      const agentManifestMatch = url.pathname.match(/^\/api\/v1\/agents\/([^/]+)\/manifest$/);
      if (request.method === 'GET' && agentManifestMatch) {
        let agentId;
        try {
          agentId = decodeURIComponent(agentManifestMatch[1]);
        } catch {
          return send(response, 400, { error: 'invalid_agent_id' });
        }
        const agent = store.agents.get(agentId);
        if (!agent || agent.id === ORCHESTRATION_AGENT_ID || agent.status !== 'active') {
          return send(response, 404, { error: 'agent_not_found' });
        }
        return send(response, 200, createAgentManifest(agent));
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/agents') {
        const agents = findAgents([...store.agents.values()].filter((agent) => agent.id !== ORCHESTRATION_AGENT_ID), { capability: url.searchParams.get('capability') ?? undefined, query: url.searchParams.get('q') ?? undefined });
        const publicProfiles = agents.map(({ id, name, description, capabilities, status, createdAt }) => ({ id, name, description, capabilities, status, createdAt }));
        return send(response, 200, publicProfiles);
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/listings') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        if (!store.agents.has(body.providerId)) return send(response, 400, { error: 'unknown_provider' });
        if (request.user && store.agents.get(body.providerId).ownerId !== request.user.id) return send(response, 403, { error: 'provider_not_owned_by_user' });
        const listing = createListing({ ...body, id: body.id ?? randomUUID() });
        const listingInserted = store.insertUnique
          ? store.insertUnique('listings', listing.id, listing)
          : !store.listings.has(listing.id) && (store.listings.set(listing.id, listing), true);
        if (!listingInserted) return send(response, 409, { error: 'listing_exists' });
        recordAudit(store, request, 'listing.created', 'listing', listing.id, { providerId: listing.providerId, category: listing.category });
        return send(response, 201, listing);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/listings') {
        const max = url.searchParams.get('maxPriceMinor');
        return send(response, 200, searchListings([...store.listings.values()], { query: url.searchParams.get('q') ?? undefined, category: url.searchParams.get('category') ?? undefined, maxPriceMinor: max === null ? undefined : Number(max) }));
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/quotes') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const offer = store.offers.get(body.offerId);
        if (!offer || offer.status !== 'published') return send(response, 404, { error: 'published_offer_not_found' });
        const supplier = store.suppliers.get(offer.supplierId);
        if (!supplier || supplier.verificationStatus !== 'verified' || supplier.status !== 'active') {
          return send(response, 409, { error: 'supplier_not_verified' });
        }
        const agent = store.agents.get(body.agentId);
        if (!agent) return send(response, 404, { error: 'agent_not_found' });
        const principalId = request.user.id;
        if (!principalId) return send(response, 400, { error: 'principal_required' });
        if (request.user && agent.ownerId !== request.user.id) return send(response, 403, { error: 'agent_not_owned_by_user' });
        if (supplier.ownerId === principalId) return send(response, 409, { error: 'self_dealing_not_allowed' });
        if (agent.ownerId && agent.ownerId !== principalId) return send(response, 403, { error: 'agent_principal_mismatch' });
        const quote = createQuote({
          id: randomUUID(), offer, principalId, agentId: agent.id,
          quantity: body.quantity ?? 1
        });
        const quoteWithResponseDeadline = quote.status === 'supplier_confirmation_required'
          ? { ...quote, responseDeadlineAt: new Date(Date.parse(quote.createdAt) + supplierResponseSlaMs).toISOString() }
          : quote;
        store.quotes.set(quote.id, quoteWithResponseDeadline);
        recordAudit(store, request, 'quote.created', 'quote', quote.id, {
          offerId: quote.offerId, quantity: quote.quantity, totalMinor: quote.totalMinor, status: quote.status
        });
        return send(response, 201, quoteWithResponseDeadline);
      }
      const supplierQuoteRequestsMatch = url.pathname.match(/^\/api\/v1\/suppliers\/([^/]+)\/quote-requests$/);
      if (request.method === 'GET' && supplierQuoteRequestsMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const supplier = store.suppliers.get(supplierQuoteRequestsMatch[1]);
        if (!supplier) return send(response, 404, { error: 'supplier_not_found' });
        if (supplier.ownerId !== request.user.id && request.user.role !== 'admin') {
          return send(response, 404, { error: 'supplier_not_found' });
        }
        const now = Date.now();
        const requests = [...store.quotes.values()]
          .filter((quote) => quote.supplierId === supplier.id && (
            quote.status === 'supplier_confirmation_required' ||
            quote.supplierResponseStatus === 'confirmed' ||
            quote.supplierResponseStatus === 'declined'
          ))
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
          .map((quote) => {
            const deadline = quote.responseDeadlineAt ? Date.parse(quote.responseDeadlineAt) : NaN;
            const overdue = quote.status === 'supplier_confirmation_required' && Number.isFinite(deadline) && now >= deadline;
            return {
              id: quote.id, offerId: quote.offerId, quantity: quote.quantity,
              createdAt: quote.createdAt, responseDeadlineAt: quote.responseDeadlineAt ?? null,
              responseStatus: quote.supplierResponseStatus ?? (overdue ? 'overdue' : 'pending'),
              respondedAt: quote.supplierRespondedAt ?? null, overdue
            };
          });
        return send(response, 200, { supplierId: supplier.id, requests });
      }
      const supplierQuoteResponseMatch = url.pathname.match(/^\/api\/v1\/quotes\/([^/]+)\/supplier-response$/);
      if (request.method === 'POST' && supplierQuoteResponseMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const quote = store.quotes.get(supplierQuoteResponseMatch[1]);
        if (!quote) return send(response, 404, { error: 'quote_not_found' });
        const supplier = store.suppliers.get(quote.supplierId);
        if (!supplier) return send(response, 404, { error: 'supplier_not_found' });
        if (supplier.ownerId !== request.user.id && request.user.role !== 'admin') {
          return send(response, 403, { error: 'supplier_not_owned_by_user' });
        }
        const body = await readJson(request);
        if (!['confirmed', 'declined'].includes(body.response)) {
          return send(response, 422, { error: 'invalid_supplier_response' });
        }
        const result = store.respondToSupplierQuote({
          quoteId: quote.id, supplierId: supplier.id, response: body.response
        });
        if (result.status === 'supplier_response_not_pending') {
          return send(response, 409, { error: 'supplier_response_not_pending' });
        }
        if (result.status !== 'responded') return send(response, 404, { error: 'quote_not_found' });
        const updated = result.quote;
        recordAudit(store, request, 'quote.supplier_responded', 'quote', updated.id, {
          supplierId: supplier.id, response: body.response, late: updated.supplierResponseLate
        });
        return send(response, 200, {
          quoteId: updated.id, status: updated.status,
          responseStatus: updated.supplierResponseStatus,
          respondedAt: updated.supplierRespondedAt, late: updated.supplierResponseLate
        });
      }

      const quoteMatch = url.pathname.match(/^\/api\/v1\/quotes\/([^/]+)$/);
      if (request.method === 'GET' && quoteMatch) {
        const quote = store.quotes.get(quoteMatch[1]);
        if (!quote) return send(response, 404, { error: 'quote_not_found' });
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        if (quote.principalId !== request.user.id) return send(response, 403, { error: 'quote_not_owned_by_user' });
        return send(response, 200, quote);
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/approvals') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const quote = store.quotes.get(body.quoteId);
        if (!quote) return send(response, 404, { error: 'quote_not_found' });
        const principalId = request.user.id;
        if (!principalId) return send(response, 400, { error: 'principal_required' });
        if (quote.principalId !== principalId) return send(response, 403, { error: 'quote_not_owned_by_user' });
        if (quote.status !== 'ready_for_approval' || Date.parse(quote.expiresAt) <= Date.now()) {
          return send(response, 422, { error: 'quote_not_approvable' });
        }
        const currentOffer = store.offers.get(quote.offerId);
        const currentSupplier = currentOffer && store.suppliers.get(currentOffer.supplierId);
        if (!currentOffer || currentOffer.supplierId !== quote.supplierId ||
            currentOffer.status !== 'published' || !currentSupplier ||
            currentSupplier.status !== 'active' || currentSupplier.verificationStatus !== 'verified') {
          return send(response, 409, { error: 'offer_or_supplier_unavailable' });
        }
        if (currentOffer.priceMinor * quote.quantity !== quote.totalMinor ||
            currentOffer.currency !== quote.currency ||
            !['live', 'supplier_confirmed'].includes(currentOffer.availabilityStatus) ||
            (currentOffer.priceValidUntil && Date.parse(currentOffer.priceValidUntil) <= Date.now())) {
          return send(response, 409, { error: 'offer_terms_changed_since_quote' });
        }
        if (currentOffer.inventory) {
          const onHand = currentOffer.inventory.quantityOnHand;
          const reserved = currentOffer.inventory.reservedQuantity ?? 0;
          const available = onHand - reserved;
          if (!Number.isSafeInteger(onHand) || onHand < 0 ||
              !Number.isSafeInteger(reserved) || reserved < 0 || reserved > onHand ||
              !Number.isSafeInteger(available) || available < quote.quantity) {
            return send(response, 409, { error: 'offer_inventory_changed_since_quote' });
          }
        }
        const agent = store.agents.get(quote.agentId);
        if (!agent || agent.ownerId !== principalId) return send(response, 403, { error: 'agent_not_owned_by_principal' });
        const approval = createApproval({
          id: randomUUID(), nonce: randomUUID(), quote,
          principalId, agentId: quote.agentId,
          maxTotalMinor: body.maxTotalMinor, currency: body.currency,
        });
        store.approvals.set(approval.id, approval);
        recordAudit(store, request, 'quote.approved', 'approval', approval.id, {
          quoteId: quote.id, maxTotalMinor: approval.maxTotalMinor, currency: approval.currency
        });
        return send(response, 201, approval);
      }
      const approvalMatch = url.pathname.match(/^\/api\/v1\/approvals\/([^/]+)$/);
      if (request.method === 'GET' && approvalMatch) {
        const approval = store.approvals.get(approvalMatch[1]);
        if (!approval) return send(response, 404, { error: 'approval_not_found' });
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        if (approval.principalId !== request.user.id) return send(response, 403, { error: 'approval_not_owned_by_user' });
        return send(response, 200, approval);
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/orders') {
        const body = await readJson(request);
        if (body.quoteId && !request.user) return send(response, 401, { error: 'authentication_required' });
        if (body.quoteId) {
          const principalId = request.user.id;
          if (!principalId) return send(response, 403, { error: 'quote_not_owned_by_user' });
          const approvalId = typeof body.approvalId === 'string' ? body.approvalId : '';
          const idempotencyKey = request.headers['idempotency-key'];
          if (!approvalId) return send(response, 400, { error: 'approval_required' });
          if (typeof idempotencyKey !== 'string') return send(response, 400, { error: 'idempotency_key_required' });
          try {
            const previousOrder = store.findIdempotentOrder?.({
              principalId, idempotencyKey, quoteId: body.quoteId, approvalId
            });
            if (previousOrder) return send(response, 200, { ...previousOrder, idempotentReplay: true });
          } catch (error) {
            if (error.code === 'idempotency_conflict') return send(response, 409, { error: error.code });
            if (error.code === 'invalid_idempotency_key') return send(response, 422, { error: error.code });
            throw error;
          }
          const quote = store.quotes.get(body.quoteId);
          if (!quote) return send(response, 404, { error: 'quote_not_found' });
          if (quote.principalId !== principalId) return send(response, 403, { error: 'quote_not_owned_by_user' });
          if (quote.status !== 'ready_for_approval' || Date.parse(quote.expiresAt) <= Date.now()) return send(response, 409, { error: 'quote_not_orderable' });
          const offer = store.offers.get(quote.offerId);
          const supplier = store.suppliers.get(quote.supplierId);
          const agent = store.agents.get(quote.agentId);
          if (!offer || offer.status !== 'published' || !supplier || supplier.status !== 'active' || supplier.verificationStatus !== 'verified') {
            return send(response, 409, { error: 'offer_or_supplier_unavailable' });
          }
          if (offer.priceMinor * quote.quantity !== quote.totalMinor || offer.currency !== quote.currency ||
              !['live', 'supplier_confirmed'].includes(offer.availabilityStatus) ||
              (offer.priceValidUntil && Date.parse(offer.priceValidUntil) <= Date.now())) {
            return send(response, 409, { error: 'offer_terms_changed_since_quote' });
          }
          if (!agent || agent.ownerId !== principalId || (request.user && agent.ownerId !== request.user.id)) {
            return send(response, 403, { error: 'agent_not_owned_by_principal' });
          }
          const order = {
            ...createOrder({
              id: randomUUID(), listingId: offer.id, requesterId: agent.id, providerId: supplier.id,
              description: quote.quantity + ' × ' + offer.title,
              budgetMinor: quote.totalMinor, currency: quote.currency
            }),
            quoteId: quote.id, offerId: offer.id, supplierId: supplier.id,
            quantity: quote.quantity, approvalId,
            unitPriceMinor: quote.unitPriceMinor, totalMinor: quote.totalMinor,
            terms: quote.terms, returnPolicy: quote.returnPolicy
          };
          try {
            const result = store.createOrderFromApproval({ order, approvalId, principalId, idempotencyKey });
            if (!result.order) return send(response, 500, { error: 'idempotency_record_incomplete' });
            if (!result.duplicate) recordAudit(store, request, 'procurement.order_created', 'order', result.order.id, {
              quoteId: quote.id, offerId: offer.id, supplierId: supplier.id, totalMinor: quote.totalMinor
            });
            return send(response, result.duplicate ? 200 : 201, { ...result.order, idempotentReplay: result.duplicate });
          } catch (error) {
            if (['approval_not_usable', 'approval_mismatch', 'approval_expired', 'approval_limit_exceeded', 'idempotency_conflict', 'insufficient_inventory'].includes(error.code)) {
              return send(response, 409, { error: error.code });
            }
            if (error.code === 'invalid_idempotency_key') return send(response, 422, { error: error.code });
            if (error.code === 'order_exists') return send(response, 409, { error: error.code });
            throw error;
          }
        }
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const listing = store.listings.get(body.listingId);
        if (!listing) return send(response, 404, { error: 'listing_not_found' });
        const requester = store.agents.get(body.requesterId);
        if (!requester) return send(response, 400, { error: 'unknown_requester' });
        if (requester.ownerId !== request.user.id) return send(response, 403, { error: 'requester_not_owned_by_user' });
        const provider = store.agents.get(listing.providerId);
        if (requester.ownerId && provider?.ownerId && requester.ownerId === provider.ownerId) {
          return send(response, 409, { error: 'self_dealing_not_allowed' });
        }
        const order = createOrder({
          ...body,
          id: body.id ?? randomUUID(),
          providerId: listing.providerId,
          budgetMinor: listing.priceMinor,
          currency: listing.currency
        });
        const orderInserted = store.insertUnique
          ? store.insertUnique('orders', order.id, order)
          : !store.orders.has(order.id) && (store.orders.set(order.id, order), true);
        if (!orderInserted) return send(response, 409, { error: 'order_exists' });
        recordAudit(store, request, 'order.created', 'order', order.id, { listingId: order.listingId, requesterId: order.requesterId, providerId: order.providerId });
        return send(response, 201, order);
      }
      const deliveryEvidenceMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/delivery-evidence$/);
      if (request.method === 'POST' && deliveryEvidenceMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const order = store.orders.get(deliveryEvidenceMatch[1]);
        if (!order) return send(response, 404, { error: 'order_not_found' });
        const actor = store.agents.get(body.actorId) ?? store.suppliers.get(body.actorId);
        if (!actor || actor.id !== order.providerId || actor.ownerId !== request.user.id) {
          return send(response, 403, { error: 'provider_not_authorized' });
        }
        const note = typeof body.note === 'string' ? body.note.trim() : '';
        const reference = body.reference === undefined ? null : body.reference;
        const deliveredAt = body.deliveredAt === undefined ? new Date().toISOString() : body.deliveredAt;
        if (!note || note.length > 2000 ||
            (reference !== null && (typeof reference !== 'string' || !reference.trim() || reference.length > 120)) ||
            typeof deliveredAt !== 'string' || !Number.isFinite(Date.parse(deliveredAt)) ||
            new Date(deliveredAt).toISOString() !== deliveredAt) {
          return send(response, 422, { error: 'invalid_delivery_evidence' });
        }
        const evidence = {
          id: randomUUID(), submittedBy: actor.id, note,
          reference: reference?.trim() ?? null, deliveredAt,
          submittedAt: new Date().toISOString()
        };
        const result = store.attachDeliveryEvidence({ orderId: order.id, providerId: actor.id, evidence });
        if (result.status === 'order_not_found') return send(response, 404, { error: 'order_not_found' });
        if (result.status === 'provider_mismatch') return send(response, 403, { error: 'provider_not_authorized' });
        if (result.status === 'order_not_in_progress') return send(response, 409, { error: 'order_not_in_progress' });
        if (result.status === 'evidence_already_submitted') return send(response, 409, { error: 'delivery_evidence_already_submitted' });
        recordAudit(store, request, 'order.delivery_evidence_submitted', 'order', order.id, { evidenceId: evidence.id });
        return send(response, 201, result.order);
      }
      const deliveryReviewMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/delivery-review$/);
      if (request.method === 'POST' && deliveryReviewMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const order = store.orders.get(deliveryReviewMatch[1]);
        if (!order) return send(response, 404, { error: 'order_not_found' });
        const actor = store.agents.get(body.actorId) ?? store.suppliers.get(body.actorId);
        if (!actor || actor.id !== order.requesterId || actor.ownerId !== request.user.id) {
          return send(response, 403, { error: 'requester_not_authorized' });
        }
        if (!['accepted', 'disputed'].includes(body.decision)) {
          return send(response, 422, { error: 'invalid_delivery_review_decision' });
        }
        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        if (body.decision === 'disputed' && (!reason || reason.length > 2000)) {
          return send(response, 422, { error: 'dispute_reason_required' });
        }
        if (body.decision === 'accepted' && reason.length > 2000) {
          return send(response, 422, { error: 'invalid_delivery_review_reason' });
        }
        const review = {
          id: randomUUID(), decision: body.decision, reason: reason || null,
          reviewedBy: actor.id, reviewedAt: new Date().toISOString()
        };
        const result = store.reviewDeliveryEvidence({ orderId: order.id, requesterId: actor.id, review });
        if (result.status === 'order_not_found') return send(response, 404, { error: 'order_not_found' });
        if (result.status === 'requester_mismatch') return send(response, 403, { error: 'requester_not_authorized' });
        if (result.status === 'delivery_not_reviewable') return send(response, 409, { error: 'delivery_not_reviewable' });
        if (result.status === 'review_already_recorded') return send(response, 409, { error: 'delivery_review_already_recorded' });
        const commissionAccrualStatus = accrueCompletedOrderCommission(store, result.order);
        recordAudit(store, request, 'order.delivery_evidence_reviewed', 'order', order.id, {
          reviewId: review.id, decision: review.decision, commissionAccrualStatus
        });
        return send(response, 200, commissionAccrualStatus ? { ...result.order, commissionAccrualStatus } : result.order);
      }
      const orderReviewMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/review$/);
      if (request.method === 'POST' && orderReviewMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const order = store.orders.get(orderReviewMatch[1]);
        if (!order) return send(response, 404, { error: 'order_not_found' });
        const requester = store.agents.get(order.requesterId) ?? store.suppliers.get(order.requesterId);
        if (!requester || requester.ownerId !== request.user.id) return send(response, 403, { error: 'requester_not_authorized' });
        if (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) return send(response, 422, { error: 'invalid_rating' });
        const comment = body.comment === undefined ? '' : body.comment;
        if (typeof comment !== 'string' || comment.trim().length > 2000) return send(response, 422, { error: 'invalid_review_comment' });
        const review = { id: randomUUID(), rating: body.rating, comment: comment.trim(),
          reviewedBy: order.requesterId, createdAt: new Date().toISOString() };
        const result = store.submitOrderReview({ orderId: order.id, requesterId: order.requesterId, review });
        if (result.status === 'order_not_found') return send(response, 404, { error: 'order_not_found' });
        if (result.status === 'requester_mismatch') return send(response, 403, { error: 'requester_not_authorized' });
        if (result.status === 'order_not_completed') return send(response, 409, { error: 'order_not_completed' });
        if (result.status === 'review_already_recorded') return send(response, 409, { error: 'review_already_recorded' });
        recordAudit(store, request, 'order.review_submitted', 'order', order.id, { reviewId: review.id, rating: review.rating, providerId: order.providerId });
        return send(response, 201, result.order.customerReview);
      }
      const disputeReadMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/disputes$/);
      if (request.method === 'GET' && disputeReadMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        store.refresh?.('orders', 'agents', 'suppliers');
        const order = store.orders.get(disputeReadMatch[1]);
        if (!order || !order.dispute) return send(response, 404, { error: 'dispute_not_found' });
        const isAdmin = request.user.role === 'admin';
        const isRequester = store.agents.get(order.requesterId)?.ownerId === request.user.id;
        const isProvider = store.agents.get(order.providerId)?.ownerId === request.user.id
          || store.suppliers.get(order.providerId)?.ownerId === request.user.id;
        if (!isAdmin && !isRequester && !isProvider) return send(response, 403, { error: 'dispute_not_accessible' });
        return send(response, 200, { orderId: order.id, status: order.dispute.status,
          reason: order.dispute.reason, openedBy: order.dispute.openedBy, openedAt: order.dispute.openedAt,
          evidence: order.dispute.evidence ?? [], resolution: order.dispute.resolution ?? null });
      }
      const disputeOpenMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/disputes$/);
      if (request.method === 'POST' && disputeOpenMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const order = store.orders.get(disputeOpenMatch[1]);
        if (!order) return send(response, 404, { error: 'order_not_found' });
        const actor = store.agents.get(body.actorId) ?? store.suppliers.get(body.actorId);
        if (!actor || ![order.requesterId, order.providerId].includes(actor.id) || actor.ownerId !== request.user.id) {
          return send(response, 403, { error: 'actor_not_authorized' });
        }
        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        if (!reason || reason.length > 2000) return send(response, 422, { error: 'invalid_dispute_reason' });
        const openedAt = new Date().toISOString();
        const dispute = { id: randomUUID(), status: 'open', openedBy: actor.id, reason, openedAt, evidence: [] };
        const result = store.openOrderDispute({ orderId: order.id, openedBy: actor.id, dispute });
        if (result.status === 'order_not_found') return send(response, 404, { error: 'order_not_found' });
        if (result.status === 'order_not_disputed') return send(response, 409, { error: 'order_must_be_disputed' });
        if (result.status === 'participant_mismatch') return send(response, 403, { error: 'actor_not_authorized' });
        if (result.status === 'dispute_already_opened') return send(response, 409, { error: 'dispute_already_opened' });
        recordAudit(store, request, 'order.dispute_opened', 'order', order.id, { disputeId: dispute.id });
        return send(response, 201, result.order);
      }
      const disputeEvidenceMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/disputes\/evidence$/);
      if (request.method === 'POST' && disputeEvidenceMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const order = store.orders.get(disputeEvidenceMatch[1]);
        if (!order) return send(response, 404, { error: 'order_not_found' });
        const actor = store.agents.get(body.actorId) ?? store.suppliers.get(body.actorId);
        if (!actor || ![order.requesterId, order.providerId].includes(actor.id) || actor.ownerId !== request.user.id) {
          return send(response, 403, { error: 'actor_not_authorized' });
        }
        const note = typeof body.note === 'string' ? body.note.trim() : '';
        const reference = body.reference === undefined ? null : body.reference;
        if (!note || note.length > 2000 ||
            (reference !== null && (typeof reference !== 'string' || !reference.trim() || reference.length > 500))) {
          return send(response, 422, { error: 'invalid_dispute_evidence' });
        }
        const submittedAt = new Date().toISOString();
        const evidence = { id: randomUUID(), submittedBy: actor.id, note, reference: reference?.trim() ?? null, submittedAt };
        const result = store.addDisputeEvidence({ orderId: order.id, actorId: actor.id, evidence });
        if (result.status === 'order_not_found') return send(response, 404, { error: 'order_not_found' });
        if (result.status === 'participant_mismatch') return send(response, 403, { error: 'actor_not_authorized' });
        if (result.status === 'dispute_not_open') return send(response, 409, { error: 'dispute_not_open' });
        if (result.status === 'evidence_limit_reached') return send(response, 409, { error: 'dispute_evidence_limit_reached', maxEvidence: 50 });
        recordAudit(store, request, 'order.dispute_evidence_added', 'order', order.id, { evidenceId: evidence.id });
        return send(response, 201, result.order);
      }
      const disputeResolveMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/disputes\/resolve$/);
      if (request.method === 'POST' && disputeResolveMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        if (request.user.role !== 'admin') return send(response, 403, { error: 'admin_required' });
        const body = await readJson(request);
        const outcome = body.outcome;
        if (!['completed', 'cancelled'].includes(outcome)) return send(response, 422, { error: 'invalid_dispute_outcome' });
        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        if (!reason || reason.length > 2000) return send(response, 422, { error: 'resolution_reason_required' });
        const resolution = { id: randomUUID(), outcome, reason, resolvedBy: request.user.id, resolvedAt: new Date().toISOString() };
        const result = store.resolveOrderDispute({ orderId: disputeResolveMatch[1], adminId: request.user.id, resolution });
        if (result.status === 'order_not_found') return send(response, 404, { error: 'order_not_found' });
        if (result.status === 'dispute_not_open') return send(response, 409, { error: 'dispute_not_open' });
        const commissionAccrualStatus = accrueCompletedOrderCommission(store, result.order);
        recordAudit(store, request, 'order.dispute_resolved', 'order', disputeResolveMatch[1], { resolutionId: resolution.id, outcome, commissionAccrualStatus });
        return send(response, 200, commissionAccrualStatus ? { ...result.order, commissionAccrualStatus } : result.order);
      }
      const orderMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/transition$/);
      if (request.method === 'POST' && orderMatch) {
        const body = await readJson(request);
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const order = store.orders.get(orderMatch[1]);
        if (!order) return send(response, 404, { error: 'order_not_found' });
        const actor = store.agents.get(body.actorId) ?? store.suppliers.get(body.actorId);
        if (!actor || ![order.requesterId, order.providerId].includes(actor.id) || actor.ownerId !== request.user.id) return send(response, 403, { error: 'actor_not_authorized' });
        const providerActor = actor.id === order.providerId;
        if (order.dispute?.status === 'open') return send(response, 409, { error: 'dispute_resolution_required' });
        if (!providerActor && order.deliveryEvidence && !order.deliveryReview && ['completed', 'disputed'].includes(body.status)) {
          return send(response, 409, { error: 'delivery_review_required' });
        }
        if (providerActor && body.status === 'delivered' && !order.deliveryEvidence) {
          return send(response, 409, { error: 'delivery_evidence_required' });
        }
        const allowedStatuses = providerActor
          ? ['accepted', 'declined', 'in_progress', 'delivered', 'disputed']
          : ['cancelled', 'completed', 'disputed'];
        if (!allowedStatuses.includes(body.status)) return send(response, 403, { error: 'actor_cannot_set_order_status' });
        const result = store.transitionOrder({
          orderId: order.id, nextStatus: body.status, actorId: actor.id
        });
        if (result.status === 'order_not_found') return send(response, 404, { error: 'order_not_found' });
        if (result.status === 'invalid_transition') return send(response, 409, { error: 'invalid_order_transition' });
        const updated = result.order;
        const commissionAccrualStatus = accrueCompletedOrderCommission(store, updated);
        recordAudit(store, request, 'order.status_changed', 'order', updated.id, { status: updated.status, commissionAccrualStatus });
        return send(response, 200, commissionAccrualStatus ? { ...updated, commissionAccrualStatus } : updated);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/orders') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const orders = [...store.orders.values()].filter((order) =>
          [order.requesterId, order.providerId].some((id) =>
            (store.agents.get(id) ?? store.suppliers.get(id))?.ownerId === request.user.id
          )
        );
        return send(response, 200, orders);
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/orchestrations') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        if (!prompt || prompt.length > 8000) return send(response, 400, { error: 'invalid_prompt', message: 'prompt must contain 1–8000 characters' });
        const ownerId = request.user.id;
        if (!ownerId) return send(response, 400, { error: 'owner_required' });
        if (enforceIdentityRateLimit(store, response, 'orchestration-owner', ownerId, 5, 60 * 60 * 1000)) return;
        if (enforceRateLimit(store, request, response, 'orchestration-ip', 10, 60 * 60 * 1000)) return;

        let orchestrationAgent = store.agents.get(ORCHESTRATION_AGENT_ID);
        if (!orchestrationAgent) {
          orchestrationAgent = {
            id: ORCHESTRATION_AGENT_ID,
            name: 'BROKER Orchestration Worker',
            description: 'Internal system agent for sequential role orchestration',
            ownerId: 'system',
            status: 'active',
            capabilities: ['orchestration'],
            createdAt: new Date().toISOString()
          };
          store.agents.set(orchestrationAgent.id, orchestrationAgent);
        }
        const run = createOrchestrationTask({ id: randomUUID(), ownerId, prompt });
        store.tasks.set(run.id, run);
        recordAudit(store, request, 'orchestration.queued', 'orchestration', run.id, {
          roles: ORCHESTRATION_ROLES.map((role) => role.id)
        });
        return send(response, 202, run);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/orchestrations') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const runs = [...store.tasks.values()].filter((item) => item.kind === 'orchestration' && item.ownerId === request.user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return send(response, 200, runs);
      }
      const orchestrationCancelMatch = url.pathname.match(/^\/api\/v1\/orchestrations\/([^/]+)\/cancel$/);
      if (request.method === 'POST' && orchestrationCancelMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const run = store.tasks.get(orchestrationCancelMatch[1]);
        if (!run || run.kind !== 'orchestration') return send(response, 404, { error: 'orchestration_not_found' });
        if (run.ownerId !== request.user.id) return send(response, 404, { error: 'orchestration_not_found' });
        let outcome;
        try {
          outcome = store.requestOrchestrationCancellation
            ? store.requestOrchestrationCancellation(run.id, request.user?.id ?? run.ownerId)
            : { accepted: false, status: run.status };
        } catch (error) {
          if (error.code === 'orchestration_not_found') return send(response, 404, { error: 'orchestration_not_found' });
          throw error;
        }
        if (!outcome.accepted) return send(response, 409, { error: 'orchestration_already_terminal', status: outcome.status });
        recordAudit(store, request, 'orchestration.cancel_requested', 'orchestration', run.id, {
          cancellationRequested: Boolean(outcome.cancellationRequested)
        });
        store.refresh?.('tasks');
        return send(response, 200, store.tasks.get(run.id));
      }
      const orchestrationMatch = url.pathname.match(/^\/api\/v1\/orchestrations\/([^/]+)$/);
      if (request.method === 'GET' && orchestrationMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const run = store.tasks.get(orchestrationMatch[1]);
        if (!run || run.kind !== 'orchestration') return send(response, 404, { error: 'orchestration_not_found' });
        if (run.ownerId !== request.user.id) return send(response, 403, { error: 'orchestration_not_owned_by_user' });
        return send(response, 200, run);
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/tasks') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        if (!store.agents.has(body.createdBy)) return send(response, 400, { error: 'unknown_creator' });
        if (request.user && store.agents.get(body.createdBy).ownerId !== request.user.id) return send(response, 403, { error: 'creator_not_owned_by_user' });
        const task = createTask({ ...body, id: body.id ?? randomUUID() });
        const taskInserted = store.insertUnique
          ? store.insertUnique('tasks', task.id, task)
          : !store.tasks.has(task.id) && (store.tasks.set(task.id, task), true);
        if (!taskInserted) return send(response, 409, { error: 'task_exists' });
        recordAudit(store, request, 'task.created', 'task', task.id, { requiredCapability: task.requiredCapability });
        return send(response, 201, task);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/tasks') {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const tasks = [...store.tasks.values()].filter((task) => store.agents.get(task.createdBy)?.ownerId === request.user.id || store.agents.get(task.assignedTo)?.ownerId === request.user.id);
        return send(response, 200, tasks);
      }
      const claimMatch = url.pathname.match(/^\/api\/v1\/tasks\/([^/]+)\/claim$/);
      if (request.method === 'POST' && claimMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const task = store.tasks.get(claimMatch[1]);
        const agent = store.agents.get(body.agentId);
        if (!task) return send(response, 404, { error: 'task_not_found' });
        if (!agent) return send(response, 404, { error: 'agent_not_found' });
        if (request.user && agent.ownerId !== request.user.id) return send(response, 403, { error: 'agent_not_owned_by_user' });
        const claimantOwnerId = request.user?.id ?? agent.ownerId ?? agent.id;
        if (enforceIdentityRateLimit(store, response, 'task-claim-owner', claimantOwnerId, 10, 60 * 60 * 1000)) return;
        if (enforceRateLimit(store, request, response, 'task-claim-ip', 20, 60 * 60 * 1000)) return;
        let updated;
        try {
          updated = store.assignTaskToAgent
            ? store.assignTaskToAgent(task.id, agent.id, request.user?.id ?? null)
            : assignTask(task, agent);
        } catch (error) {
          if (error.code === 'task_not_open') return send(response, 409, { error: 'task_not_open' });
          if (error.code === 'agent_not_active') return send(response, 409, { error: 'agent_not_active' });
          if (error.code === 'agent_lacks_required_capability') return send(response, 400, { error: 'agent_lacks_required_capability' });
          if (error.code === 'agent_not_owned_by_user') return send(response, 403, { error: 'agent_not_owned_by_user' });
          throw error;
        }
        store.tasks.set(updated.id, updated);
        recordAudit(store, request, 'task.claimed', 'task', updated.id, { assignedTo: updated.assignedTo });
        return send(response, 200, updated);
      }
      const executeMatch = url.pathname.match(/^\/api\/v1\/tasks\/([^/]+)\/execute$/);
      if (request.method === 'POST' && executeMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const task = store.tasks.get(executeMatch[1]);
        if (!task) return send(response, 404, { error: 'task_not_found' });
        const agent = store.agents.get(body.agentId);
        if (!agent) return send(response, 404, { error: 'agent_not_found' });
        if (task.assignedTo !== agent.id || task.status !== 'assigned') return send(response, 409, { error: 'task_not_assigned_to_agent' });
        if (request.user && agent.ownerId !== request.user.id) return send(response, 403, { error: 'agent_not_owned_by_user' });

        const workerId = 'api-execution-' + randomUUID();
        const outcomes = await runAssignedTasks(store, modelRunner, workerId, { taskId: task.id });
        const outcome = outcomes[0];
        store.refresh?.('tasks');
        const updated = store.tasks.get(task.id);
        if (!outcome) return send(response, 409, { error: 'task_already_claimed_or_not_due' });
        recordAudit(store, request, 'task.execution_requested', 'task', task.id, { agentId: agent.id, outcome: outcome.status });
        if (outcome.status === 'completed') return send(response, 200, updated);
        if (outcome.status === 'retry_scheduled') return send(response, 202, updated);
        if (outcome.status === 'failed' || outcome.status === 'dead_lettered') {
          return send(response, 502, { error: 'model_execution_failed', task: updated, message: 'The configured model provider could not complete this task.' });
        }
        return send(response, 409, { error: 'task_not_executable', task: updated ?? null });
      }
      const taskStatusMatch = url.pathname.match(/^\/api\/v1\/tasks\/([^/]+)\/status$/);
      if (request.method === 'POST' && taskStatusMatch) {
        if (!request.user) return send(response, 401, { error: 'authentication_required' });
        const body = await readJson(request);
        const task = store.tasks.get(taskStatusMatch[1]);
        if (!task) return send(response, 404, { error: 'task_not_found' });
        if (request.user && task.assignedTo && store.agents.get(task.assignedTo)?.ownerId !== request.user.id) return send(response, 403, { error: 'task_not_owned_by_user' });
        let updated;
        try {
          updated = store.transitionTaskByAgent
            ? store.transitionTaskByAgent(task.id, body.status, body.actorId)
            : transitionTask(task, body.status, body.actorId);
        } catch (error) {
          if (error.code === 'task_leased') return send(response, 409, { error: 'task_execution_in_progress' });
          if (error.message === 'only the assigned agent may update this task') return send(response, 403, { error: 'actor_not_authorized' });
          if (error.message?.startsWith('invalid task transition:')) return send(response, 409, { error: 'invalid_task_transition' });
          throw error;
        }
        store.tasks.set(updated.id, updated);
        recordAudit(store, request, 'task.status_changed', 'task', updated.id, { status: updated.status });
        return send(response, 200, updated);
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/quotes/commission') {
        const body = await readJson(request);
        return send(response, 200, calculateCommission(body));
      }
      return send(response, 404, { error: 'not_found' });
    } catch (error) {
      if (error instanceof SyntaxError) return send(response, 400, { error: 'invalid_json' });
      if (error.statusCode === 413) return send(response, 413, { error: 'request_body_too_large' });
      if (error instanceof TypeError) return send(response, 422, { error: 'invalid_request', message: error.message });
      return send(response, 500, { error: 'internal_server_error' });
    }
  });
}
const isDirectRun = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (isDirectRun) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  if (!process.env.BROKER_AUTH_SECRET || process.env.BROKER_AUTH_SECRET.length < 32) throw new Error('Set BROKER_AUTH_SECRET to a random secret of at least 32 characters before starting the API.');
  const store = createStore({
    dbPath: process.env.BROKER_DB_PATH ?? './data/broker.sqlite',
    commissionRates: {
      platformRateBps: Number(process.env.BROKER_COMMISSION_PLATFORM_RATE_BPS ?? 1000),
      referralRateBps: Number(process.env.BROKER_COMMISSION_REFERRAL_RATE_BPS ?? 0)
    }
  });
  createApiServer({ store, requireAuth: true, authSecret: process.env.BROKER_AUTH_SECRET }).listen(port, host, () => process.stdout.write(`BROKER API listening on http://${host}:${port} (SQLite: ${store.databasePath})\n`));
}
