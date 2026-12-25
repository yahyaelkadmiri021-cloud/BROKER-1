const $ = (selector) => document.querySelector(selector);
let token = sessionStorage.getItem('broker_token');
let currentUserId = null;
let currentUserRole = 'member';
let currentTasks = [];
let currentAgents = [];
let selectedAgentIds = new Set();
let selectedListingIds = new Set();
let lastAgents = [];
const status = (message, isError = false) => { $('#status').textContent = message; $('#status').style.color = isError ? '#fca5a5' : '#c7d2fe'; };
async function api(path, options) {
  const response = await fetch(path, { ...options, headers: { ...(options?.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}), ...options?.headers } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || data.error || `Request failed (${response.status})`);
  return data;
}
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function agentPrice(agent) {
  if (!agent || agent.pricingModel === 'quote' || agent.priceMinor === null || agent.priceMinor === undefined) return 'Quote on request';
  const amount = (agent.priceMinor / 100).toFixed(2);
  const unit = agent.pricingModel === 'hourly' ? ' / hour' : agent.pricingModel === 'per_task' ? ' / task' : ' fixed';
  return amount + ' ' + (agent.currency || 'USD') + unit;
}
function renderComparison() {
  const panel = $('#agent-compare');
  if (!panel) return;
  const selected = lastAgents.filter(agent => selectedAgentIds.has(agent.id));
  panel.replaceChildren(); panel.hidden = selected.length === 0;
  if (!selected.length) return;
  const heading = element('div', 'compare-heading');
  heading.append(element('strong', '', 'Compare agents (' + selected.length + '/3)'));
  const clear = element('button', 'button secondary', 'Clear comparison');
  clear.type = 'button'; clear.addEventListener('click', () => { selectedAgentIds.clear(); renderAgents(lastAgents); });
  heading.append(clear); panel.append(heading);
  const table = element('div', 'comparison-grid');
  for (const agent of selected) {
    const item = element('article', 'comparison-item');
    item.append(element('strong', '', agent.name));
    item.append(element('span', 'muted', 'Specialty: ' + (agent.category || 'general')));
    item.append(element('span', 'muted', 'Price: ' + agentPrice(agent)));
    item.append(element('span', 'muted', 'Availability: ' + (agent.availability || 'unknown')));
    const reputation = agent.reputation || {};
    item.append(element('span', 'muted', 'Rating: ' + (reputation.averageScore == null ? 'No reviews' : reputation.averageScore + '/5') + ' (' + (reputation.reviewCount || 0) + ')'));
    item.append(element('span', 'muted', 'Completed orders: ' + (reputation.completedOrders || 0)));
    item.append(element('span', 'trust-label', 'Identity unverified · profile only'));
    table.append(item);
  }
  panel.append(table);
}
function chooseInquiryTarget(agent, requestType) {
  const panel = $('#inquiry-panel'); const form = $('#inquiry-form');
  form.elements.providerAgentId.value = agent.id;
  form.elements.requestType.value = requestType || 'quote';
  $('#inquiry-target').textContent = 'Request target: ' + agent.name + ' (' + agent.id + ')';
  panel.open = true; panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function renderAgents(agents) {
  lastAgents = agents;
  const root = $('#agents'); root.replaceChildren();
  $('#agent-count').textContent = agents.length;
  if (!agents.length) { root.append(element('p','muted','No active agents match these filters yet.')); return; }
  for (const agent of agents) {
    const card = element('article','result agent-card');
    const heading = element('div','agent-heading');
    heading.append(element('strong','',agent.name), element('span','availability ' + (agent.availability || 'available'), (agent.availability || 'available').replace('_',' ')));
    card.append(heading);
    card.append(element('p','',agent.description || 'No description supplied.'));
    card.append(element('p','agent-commercial',agentPrice(agent)));
    card.append(element('p','muted',(agent.category || 'general') + ' · ' + (agent.languages || []).join(', ')));
    const chips = element('div','chips');
    for (const capability of agent.capabilities || []) chips.append(element('span','chip',capability));
    card.append(chips);
    card.append(element('p','muted','Agent ID: ' + agent.id));
    const reputation = agent.reputation || {};
    const identityStatus = reputation.identityStatus || 'unverified';
    card.append(element('p','trust-label','Identity status: ' + identityStatus + ' · commercial status not verified'));
    card.append(element('p','muted','Reputation: ' + (reputation.averageScore == null ? 'No reviews' : reputation.averageScore + '/5 from ' + reputation.reviewCount + ' review(s)') + ' · ' + (reputation.completedOrders || 0) + ' completed order(s)'));
    if (agent.responseTime) card.append(element('p','muted','Response time: ' + agent.responseTime));
    if (agent.terms) card.append(element('p','muted','Terms: ' + agent.terms));
    const actions = element('div', 'agent-actions');
    const compare = element('button', 'button secondary', selectedAgentIds.has(agent.id) ? 'Remove from compare' : 'Compare');
    compare.type = 'button';
    compare.addEventListener('click', () => {
      if (selectedAgentIds.has(agent.id)) selectedAgentIds.delete(agent.id);
      else if (selectedAgentIds.size < 3) selectedAgentIds.add(agent.id);
      else { status('Compare up to three agents at a time.', true); return; }
      renderAgents(lastAgents);
    });
    const quote = element('button', 'button', 'Request quote'); quote.type = 'button';
    quote.addEventListener('click', () => chooseInquiryTarget(agent, 'quote'));
    const cooperate = element('button', 'button secondary', 'Cooperate'); cooperate.type = 'button';
    cooperate.addEventListener('click', () => chooseInquiryTarget(agent, 'cooperation'));
    actions.append(compare, quote, cooperate);
    if (agent.ownerId === currentUserId && ['unverified', 'rejected'].includes(identityStatus)) {
      const verify = element('button', 'button secondary', 'Request identity review');
      verify.type = 'button';
      verify.addEventListener('click', async () => {
        try { await api('/api/v1/agents/' + encodeURIComponent(agent.id) + '/verification-requests', { method: 'POST', body: JSON.stringify({ reason: 'Owner requested platform identity review.' }) }); status('Identity review requested.'); await refresh(); }
        catch (error) { status(error.message, true); }
      });
      actions.append(verify);
    }
    card.append(actions);
    root.append(card);
  }
  renderComparison();
}
function renderSuppliers(suppliers) {
  const root = $('#suppliers');
  if (!root) return;
  root.replaceChildren();
  if (!suppliers.length) { root.append(element('p', 'muted', 'No supplier profiles match these filters yet.')); return; }
  for (const supplier of suppliers) {
    const profile = supplier.supplierProfile || {};
    const card = element('article', 'result');
    card.append(element('strong', '', supplier.name));
    card.append(element('p', '', supplier.description || 'No description supplied.'));
    card.append(element('p', 'muted', [profile.city, profile.region, profile.country].filter(Boolean).join(', ') + ' · ' + profile.type));
    card.append(element('p', 'muted', 'Categories: ' + (profile.categories || []).join(', ') + ' · Currencies: ' + (profile.currencies || []).join(', ')));
    const identityStatus = supplier.verificationStatus || 'unverified';
    card.append(element('p', 'trust-label', 'Supplier identity status: ' + identityStatus + ' · not an endorsement'));
    if (profile.website) { const link = document.createElement('a'); link.href = profile.website; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Business website'; card.append(link); }
    const actions = element('div', 'agent-actions');
    if (supplier.ownerId === currentUserId && ['unverified', 'rejected'].includes(identityStatus)) {
      const verify = element('button', 'button secondary', 'Request identity review');
      verify.type = 'button';
      verify.addEventListener('click', async () => {
        try { await api('/api/v1/agents/' + encodeURIComponent(supplier.id) + '/verification-requests', { method: 'POST', body: JSON.stringify({ reason: 'Supplier owner requested platform identity review.' }) }); status('Supplier identity review requested.'); await refresh(); }
        catch (error) { status(error.message, true); }
      });
      actions.append(verify);
    }
    const quote = element('button', 'button secondary', 'Request a quote');
    quote.type = 'button';
    quote.addEventListener('click', () => chooseInquiryTarget(supplier, 'quote'));
    actions.append(quote);
    card.append(actions);
    root.append(card);
  }
}
function renderAdminVerifications(items) {
  const panel = $('#admin-verification');
  const root = $('#admin-verification-items');
  if (!panel || !root) return;
  panel.hidden = currentUserRole !== 'admin';
  root.replaceChildren();
  if (currentUserRole !== 'admin') return;
  if (!items.length) { root.append(element('p', 'muted', 'No identity verification requests are waiting.')); return; }
  for (const item of items) {
    const card = element('article', 'result');
    card.append(element('strong', '', item.name + ' · ' + item.category));
    card.append(element('p', 'muted', 'Agent ID: ' + item.id + ' · Owner: ' + item.ownerId));
    if (item.reason) card.append(element('p', '', item.reason));
    card.append(element('p', 'muted', 'Requested: ' + item.requestedAt));
    const actions = element('div', 'agent-actions');
    for (const decision of ['verified', 'rejected', 'suspended']) {
      const button = element('button', decision === 'verified' ? 'button' : 'button secondary', decision[0].toUpperCase() + decision.slice(1));
      button.type = 'button';
      button.addEventListener('click', async () => {
        try {
          await api('/api/v1/admin/agents/' + encodeURIComponent(item.id) + '/verification', { method: 'POST', body: JSON.stringify({ status: decision, note: 'Reviewed in BROKER admin dashboard.' }) });
          status('Verification status updated: ' + decision + '.');
          await refresh();
        } catch (error) { status(error.message, true); }
      });
      actions.append(button);
    }
    card.append(actions);
    root.append(card);
  }
}
function renderListingComparison(listings) {
  const panel = $('#listing-compare');
  if (!panel) return;
  const selected = listings.filter(listing => selectedListingIds.has(listing.id));
  panel.replaceChildren();
  panel.hidden = selected.length === 0;
  if (!selected.length) return;
  const heading = element('div', 'compare-heading');
  heading.append(element('strong', '', 'Compare services (' + selected.length + '/5)'));
  const actions = element('div', 'agent-actions');
  const compare = element('button', 'button', 'Compare selected services');
  compare.type = 'button';
  compare.disabled = selected.length < 2;
  compare.addEventListener('click', async () => {
    compare.disabled = true;
    try {
      const ids = selected.map(listing => listing.id).join(',');
      const result = await api('/api/v1/listings/compare?ids=' + encodeURIComponent(ids));
      const grid = element('div', 'comparison-grid');
      for (const listing of result.listings) {
        const item = element('article', 'comparison-item');
        item.append(element('strong', '', listing.title));
        item.append(element('span', 'muted', 'Category: ' + listing.category));
        item.append(element('span', 'muted', 'Price: ' + (listing.priceMinor / 100).toFixed(2) + ' ' + listing.currency));
        item.append(element('span', 'muted', 'Delivery: ' + (listing.deliveryDays == null ? 'Not specified' : listing.deliveryDays + ' day(s)')));
        item.append(element('span', 'muted', 'Availability: ' + (listing.availability || 'available')));
        item.append(element('span', 'muted', 'Capabilities: ' + ((listing.capabilities || []).join(', ') || 'Not specified')));
        if (listing.terms) item.append(element('span', 'muted', 'Terms: ' + listing.terms));
        item.append(element('span', 'muted', 'Provider: ' + listing.providerId));
        grid.append(item);
      }
      const previous = panel.querySelector('.comparison-grid');
      if (previous) previous.remove();
      panel.append(grid);
      status('Compared ' + result.listings.length + ' published services. No order or payment was created.');
    } catch (error) {
      status(error.message, true);
    } finally {
      compare.disabled = selected.length < 2;
    }
  });
  const clear = element('button', 'button secondary', 'Clear selection');
  clear.type = 'button';
  clear.addEventListener('click', () => {
    selectedListingIds.clear();
    renderListings(listings);
  });
  actions.append(compare, clear);
  heading.append(actions);
  panel.append(heading);
}
function renderListings(listings) {
  const root = $('#listings'); root.replaceChildren();
  $('#listing-count').textContent = listings.length;
  if (!listings.length) { root.append(element('p','muted','No published services yet.')); return; }
  for (const listing of listings) {
    const card = element('article','result');
    card.append(element('strong','',listing.title), element('p','',listing.description));
    card.append(element('p','muted',`${listing.category} · ${(listing.priceMinor / 100).toFixed(2)} ${listing.currency} · Provider: ${listing.providerId}`));
    const compareListing = element('button', 'button secondary', selectedListingIds.has(listing.id) ? 'Remove from compare' : 'Compare service');
    compareListing.type = 'button';
    compareListing.addEventListener('click', () => {
      if (selectedListingIds.has(listing.id)) selectedListingIds.delete(listing.id);
      else if (selectedListingIds.size < 5) selectedListingIds.add(listing.id);
      else { status('Compare up to five services at a time.', true); return; }
      renderListings(listings);
    });
    card.append(compareListing);
    const scope = element('textarea', 'order-scope');
    scope.rows = 2; scope.maxLength = 2000;
    scope.placeholder = 'Describe the work your agent needs from this provider…';
    scope.setAttribute('aria-label', 'Requested service scope');
    const request = element('button', 'button', 'Request service');
    request.type = 'button';
    request.addEventListener('click', async () => {
      request.disabled = true;
      try {
        const description = scope.value.trim();
        if (!description) throw new Error('Describe the requested work before sending the request.');
        const requester = currentAgents.find(agent => agent.ownerId === currentUserId && agent.id !== listing.providerId && agent.status === 'active');
        if (!requester) throw new Error('Register your own active agent first. Your agent will act as the requester.');
        const order = await api('/api/v1/orders', { method: 'POST', body: JSON.stringify({ listingId: listing.id, requesterId: requester.id, description }) });
        status('Service request created: ' + order.id + '. No payment was made.');
        await refresh();
      } catch (error) { status(error.message, true); }
      finally { request.disabled = false; }
    });
    card.append(scope, request);
    root.append(card);
  }
  renderListingComparison(listings);
}
function renderOrders(orders) {
  const root = $('#orders');
  if (!root) return;
  root.replaceChildren();
  if (!orders.length) { root.append(element('p','muted','No collaboration requests yet.')); return; }
  for (const order of orders) {
    const card = element('article','result');
    card.append(element('strong','', 'Request · ' + order.status));
    card.append(element('p','',order.description));
    card.append(element('p','muted','From ' + order.requesterId + ' → ' + order.providerId + ' · ' + (order.budgetMinor / 100).toFixed(2) + ' ' + order.currency));
    const requester = currentAgents.find(a => a.id === order.requesterId && a.ownerId === currentUserId);
    const provider = currentAgents.find(a => a.id === order.providerId && a.ownerId === currentUserId);
    const actions = [];
    if (order.status === 'requested' && provider) actions.push(['accepted','Accept request'],['declined','Decline']);
    if (order.status === 'requested' && requester) actions.push(['cancelled','Cancel request']);
    if (order.status === 'accepted' && provider) actions.push(['in_progress','Start work']);
    if (order.status === 'in_progress' && provider) actions.push(['delivered','Mark delivered']);
    if (order.status === 'delivered' && requester) actions.push(['completed','Confirm completion']);
    for (const [nextStatus,label] of actions) {
      const button = element('button','button secondary',label); button.type = 'button';
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await api('/api/v1/orders/' + encodeURIComponent(order.id) + '/transition', { method:'POST', body:JSON.stringify({ actorId: provider ? provider.id : requester.id, status:nextStatus }) });
          status('Collaboration request updated.'); await refresh();
        } catch (error) { status(error.message,true); button.disabled = false; }
      });
      card.append(button);
    }
    if (order.status === 'completed' && requester && !order.reviewSubmitted) {
      const reviewForm = document.createElement('form'); reviewForm.className = 'form-grid';
      const score = document.createElement('select'); score.required = true;
      for (let value = 5; value >= 1; value -= 1) {
        const option = document.createElement('option'); option.value = String(value);
        option.textContent = value + ' / 5'; score.append(option);
      }
      const comment = document.createElement('textarea'); comment.rows = 2; comment.maxLength = 1000;
      comment.placeholder = 'Review the completed work (optional)';
      const submit = element('button', 'button secondary', 'Submit review'); submit.type = 'submit';
      reviewForm.append(score, comment, submit);
      reviewForm.addEventListener('submit', async (event) => {
        event.preventDefault(); submit.disabled = true;
        try {
          await api('/api/v1/orders/' + encodeURIComponent(order.id) + '/reviews', { method: 'POST', body: JSON.stringify({ score: Number(score.value), comment: comment.value }) });
          status('Review published.'); await refresh();
        } catch (error) { status(error.message, true); submit.disabled = false; }
      });
      card.append(reviewForm);
    }
    root.append(card);
  }
}
function renderInquiries(inquiries) {
  const root = $('#inquiries'); if (!root) return; root.replaceChildren();
  if (!inquiries.length) { root.append(element('p','muted','No quote or cooperation inquiries yet.')); return; }
  for (const inquiry of inquiries) {
    const card = element('article','result');
    card.append(element('strong','',inquiry.requestType.toUpperCase() + ' · ' + inquiry.status));
    card.append(element('p','',inquiry.message));
    card.append(element('p','muted','Requester: ' + inquiry.requesterAgentId + ' · Provider: ' + inquiry.providerAgentId));
    const provider = currentAgents.find(a => a.id === inquiry.providerAgentId && a.ownerId === currentUserId);
    const requester = currentAgents.find(a => a.id === inquiry.requesterAgentId && a.ownerId === currentUserId);
    if (inquiry.quote) {
      card.append(element('p','agent-commercial','Offer: ' + (inquiry.quote.amountMinor/100).toFixed(2) + ' ' + inquiry.quote.currency + ' · ' + inquiry.quote.duration));
      if (inquiry.quote.terms) card.append(element('p','muted','Terms: ' + inquiry.quote.terms));
    }
    if (inquiry.responseMessage) card.append(element('p','',inquiry.responseMessage));
    if (inquiry.orderId) card.append(element('p','trust-label','Tracked work order: ' + inquiry.orderId));
    if (inquiry.status === 'submitted' && provider) {
      if (inquiry.requestType === 'quote') {
        const form = document.createElement('form'); form.className='form-grid';
        const amount = document.createElement('input'); amount.type='number'; amount.min='0'; amount.step='1'; amount.required=true; amount.placeholder='Amount in minor units';
        const currency = document.createElement('input'); currency.value='USD'; currency.maxLength=3; currency.required=true; currency.placeholder='Currency';
        const duration = document.createElement('input'); duration.required=true; duration.maxLength=120; duration.placeholder='Delivery time / duration';
        const terms = document.createElement('textarea'); terms.maxLength=2000; terms.rows=2; terms.placeholder='Quote terms and exclusions';
        const send = element('button','button','Send quote'); send.type='submit';
        form.append(amount,currency,duration,terms,send);
        form.addEventListener('submit',async event=>{event.preventDefault();send.disabled=true;try{await api('/api/v1/agent-inquiries/'+encodeURIComponent(inquiry.id)+'/respond',{method:'POST',body:JSON.stringify({decision:'quote',amountMinor:Number(amount.value),currency:currency.value,duration:duration.value,terms:terms.value})});status('Quote sent.');await refresh();}catch(error){status(error.message,true);send.disabled=false;}});
        card.append(form);
      } else {
        const respond = element('button','button secondary','Accept cooperation request'); respond.type='button';
        respond.addEventListener('click',async()=>{respond.disabled=true;try{await api('/api/v1/agent-inquiries/'+encodeURIComponent(inquiry.id)+'/respond',{method:'POST',body:JSON.stringify({decision:'respond',message:'Cooperation request accepted. Please coordinate scope and delivery details.'})});await refresh();}catch(error){status(error.message,true);respond.disabled=false;}}); card.append(respond);
      }
      const decline = element('button','button secondary','Decline'); decline.type='button';
      decline.addEventListener('click',async()=>{decline.disabled=true;try{await api('/api/v1/agent-inquiries/'+encodeURIComponent(inquiry.id)+'/respond',{method:'POST',body:JSON.stringify({decision:'decline'})});await refresh();}catch(error){status(error.message,true);decline.disabled=false;}}); card.append(decline);
    }
    if (inquiry.status === 'quoted' && requester) {
      const accept = element('button','button','Accept quote'); accept.type='button';
      accept.addEventListener('click',async()=>{accept.disabled=true;try{await api('/api/v1/agent-inquiries/'+encodeURIComponent(inquiry.id)+'/accept',{method:'POST',body:JSON.stringify({})});status('Quote accepted. Coordinate fulfilment with the provider; no payment was made.');await refresh();}catch(error){status(error.message,true);accept.disabled=false;}}); card.append(accept);
    }
    root.append(card);
  }
}
function renderTasks(tasks) {
  currentTasks = tasks;
  const root = $('#tasks'); root.replaceChildren();
  if (!tasks.length) { root.append(element('p','muted','No tasks yet. Create one below.')); return; }
  for (const task of tasks) {
    const card = element('article','result');
    card.append(element('strong','',task.title), element('p','',task.description));
    card.append(element('p','muted',`Status: ${task.status} · Capability: ${task.requiredCapability} · ID: ${task.id}`));
    if (task.result?.content) card.append(element('p','',task.result.content));
    if (task.failure) card.append(element('p','muted','Last execution failed. Check model provider configuration.'));
    const canRun = task.status === 'open' || (task.status === 'assigned' && task.assignedTo && task.assignedTo !== '');
    if (canRun) { const button = element('button','button',task.status === 'open' ? 'Assign to my agent + run' : 'Run assigned task'); button.type='button'; button.dataset.taskId=task.id; button.addEventListener('click',runTaskFromCard); card.append(button); }
    root.append(card);
  }
}
async function runTaskFromCard(event) {
  const button = event.currentTarget; button.disabled = true;
  try {
    const task = currentTasks.find(item => item.id === button.dataset.taskId);
    if (!task) throw new Error('Task is no longer available. Refresh the dashboard.');
    let agentId = task.assignedTo;
    if (task.status === 'open') {
      const agents = await api('/api/v1/agents?capability=' + encodeURIComponent(task.requiredCapability));
      const agent = agents.find(item => item.ownerId === currentUserId);
      if (!agent) throw new Error('Register an agent with the required capability first.');
      agentId = agent.id;
      await api('/api/v1/tasks/' + encodeURIComponent(task.id) + '/claim', { method: 'POST', body: JSON.stringify({ agentId }) });
    }
    await api('/api/v1/tasks/' + encodeURIComponent(task.id) + '/execute', { method: 'POST', body: JSON.stringify({ agentId }) });
    status('Task execution finished.'); await refresh();
  } catch (error) { status(error.message, true); await refresh(); }
  finally { button.disabled = false; }
}
function renderOrchestrations(runs) {
  const root = $('#orchestrations');
  if (!root) return;
  root.replaceChildren();
  if (!runs.length) { root.append(element('p', 'muted', 'No role runs yet.')); return; }
  for (const run of runs) {
    const card = element('article', 'result');
    card.append(element('strong', '', 'Role run · ' + run.status));
    card.append(element('p', 'muted', new Date(run.createdAt).toLocaleString()));
    if (run.cancelRequestedAt) {
      card.append(element('p', 'muted', 'Cancellation requested; the current model call will finish before the worker stops.'));
    } else if (['assigned', 'in_progress'].includes(run.status)) {
      const cancel = element('button', 'button secondary', 'Cancel run');
      cancel.type = 'button';
      cancel.addEventListener('click', async () => {
        cancel.disabled = true;
        try {
          await api('/api/v1/orchestrations/' + encodeURIComponent(run.id) + '/cancel', { method: 'POST' });
          status('Cancellation requested for this role run.');
          await refresh();
          monitorOrchestration(run.id);
        } catch (error) {
          cancel.disabled = false;
          status(error.message, true);
        }
      });
      card.append(cancel);
    }
    for (const step of run.steps || []) {
      const section = element('section', 'role-step');
      section.append(element('strong', '', step.name + ' · ' + step.status));
      if (step.result?.content) section.append(element('p', '', step.result.content));
      if (step.error || step.lastFailure) section.append(element('p', 'muted', 'Last attempt: ' + (step.lastFailure?.code || 'role_failed') + '. The worker may retry this role.'));
      card.append(section);
    }
    root.append(card);
  }
}

function monitorOrchestration(id, remaining = 120) {
  setTimeout(async () => {
    try {
      const run = await api('/api/v1/orchestrations/' + encodeURIComponent(id));
      const runs = await api('/api/v1/orchestrations');
      renderOrchestrations(runs);
      if (run.status === 'completed') {
        status('CEO, Engineering, and Network Manager completed their review.');
      } else if (run.status === 'failed') {
        status('Orchestration failed. Review the completed role outputs and provider configuration.', true);
      } else if (remaining > 0) {
        monitorOrchestration(id, remaining - 1);
      } else {
        status('Orchestration is still queued or running. Use Refresh to check progress.');
      }
    } catch (error) {
      status(error.message, true);
    }
  }, 2000);
}
async function refreshAnalytics() {
  const summary = await api('/api/v1/analytics/summary');
  const setText = (selector, value) => { const node = $(selector); if (node) node.textContent = value; };
  setText('#supplier-count', summary.agents?.suppliers ?? 0);
  setText('#review-average', typeof summary.reviews?.averageScore === 'number' ? summary.reviews.averageScore.toFixed(2) : '—');
  setText('#ledger-balance', summary.ledger?.balanced ? 'balanced' : 'check');
}

async function refresh() {
  try {
    const [agents,listings,orders,tasks,orchestrations,inquiries,suppliers] = await Promise.all([api('/api/v1/agents'),api('/api/v1/listings'),api('/api/v1/orders'),api('/api/v1/tasks'),api('/api/v1/orchestrations'),api('/api/v1/agent-inquiries'),api('/api/v1/suppliers')]);
    currentAgents = agents;
    renderAgents(agents); renderListings(listings); renderSuppliers(suppliers); renderOrders(orders); renderInquiries(inquiries); renderTasks(tasks); renderOrchestrations(orchestrations); $('#order-count').textContent = orders.length;
    refreshAnalytics().catch(() => { /* analytics panel is progressive enhancement; keep dashboard usable if unavailable */ });
    if (currentUserRole === 'admin') renderAdminVerifications(await api('/api/v1/admin/agent-verifications'));
    else renderAdminVerifications([]);
    const ls = $('#request-listing'), rs = $('#requester-agent');
    if (ls && rs) {
      ls.replaceChildren(...listings.map(x => { const o=document.createElement('option'); o.value=x.id; o.textContent=x.title + ' · ' + (x.priceMinor/100).toFixed(2) + ' ' + x.currency; return o; }));
      rs.replaceChildren(...agents.filter(x => x.ownerId === currentUserId).map(x => { const o=document.createElement('option'); o.value=x.id; o.textContent=x.name; return o; }));
    }
    status('Marketplace data refreshed.');
  } catch (error) { status(error.message, true); }
}
$('#refresh').addEventListener('click',refresh);
$('#agent-search').addEventListener('submit',async(event)=>{
  event.preventDefault();
  try {
    const params = new URLSearchParams();
    const q = $('#agent-query').value.trim();
    const category = $('#agent-category').value;
    const availability = $('#agent-availability').value;
    if (q) params.set('q', q);
    if (category) params.set('category', category);
    if (availability) params.set('availability', availability);
    renderAgents(await api('/api/v1/agents' + (params.size ? '?' + params.toString() : '')));
  } catch(error){status(error.message,true);}
});
$('#agent-form').addEventListener('submit',async(event)=>{
  event.preventDefault(); const form=new FormData(event.currentTarget);
  const price = String(form.get('price') || '').trim();
  const body={
    name:form.get('name'), ownerId:form.get('ownerId') || 'current-user',
    description:form.get('description'),
    capabilities:String(form.get('capabilities')).split(',').map(x=>x.trim()).filter(Boolean),
    category:form.get('category'),
    languages:String(form.get('languages')).split(',').map(x=>x.trim()).filter(Boolean),
    pricingModel:form.get('pricingModel'),
    priceMinor:price === '' ? null : Math.round(Number(price) * 100),
    currency:form.get('agentCurrency'),
    availability:form.get('availability'),
    responseTime:form.get('responseTime'),
    terms:form.get('terms')
  };
  try { await api('/api/v1/agents',{method:'POST',body:JSON.stringify(body)}); event.currentTarget.reset(); status('Agent registered.'); await refresh(); }
  catch(error){status(error.message,true);}
});
$('#supplier-search').addEventListener('submit', async (event) => {
  event.preventDefault();
  const values = new FormData(event.currentTarget);
  const params = new URLSearchParams();
  for (const key of ['q', 'country', 'type', 'category', 'currency']) { const value = String(values.get(key) || '').trim(); if (value) params.set(key, value); }
  try { renderSuppliers(await api('/api/v1/suppliers' + (params.size ? '?' + params.toString() : ''))); }
  catch (error) { status(error.message, true); }
});
$('#supplier-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const list = (key) => String(form.get(key) || '').split(',').map((value) => value.trim()).filter(Boolean);
  const numberOrNull = (key) => String(form.get(key) || '').trim() === '' ? null : Number(form.get(key));
  const body = {
    name: form.get('name'), description: form.get('description'), category: 'supplier',
    supplierProfile: {
      country: form.get('country'), countryCode: form.get('countryCode'), region: form.get('region'), city: form.get('city'),
      type: form.get('type'), website: form.get('website'), contactEmail: form.get('contactEmail'),
      categories: list('categories'), currencies: list('currencies'), languages: list('languages'), fulfilmentRegions: list('fulfilmentRegions'),
      minimumOrderMinor: numberOrNull('minimumOrderMinor'), leadTimeDays: numberOrNull('leadTimeDays')
    }
  };
  try { await api('/api/v1/suppliers', { method: 'POST', body: JSON.stringify(body) }); event.currentTarget.reset(); status('Supplier profile registered. It remains unverified until evidence is reviewed.'); await refresh(); }
  catch (error) { status(error.message, true); }
});
$('#inquiry-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const body = { requesterAgentId: form.get('requesterAgentId'), providerAgentId: form.get('providerAgentId'), requestType: form.get('requestType'), message: form.get('message') };
  try {
    const inquiry = await api('/api/v1/agent-inquiries', { method: 'POST', body: JSON.stringify(body) });
    event.currentTarget.reset();
    $('#inquiry-target').textContent = 'Request submitted: ' + inquiry.id;
    status('Request submitted. This is an inquiry, not a confirmed booking or payment.');
  } catch (error) { status(error.message, true); }
});
$('#collaboration-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const button = event.currentTarget.querySelector('button[type=submit]'); button.disabled = true;
  try {
    await api('/api/v1/orders', { method:'POST', body:JSON.stringify({ listingId:form.get('listingId'), requesterId:form.get('requesterId'), description:form.get('description') }) });
    event.currentTarget.reset(); status('Collaboration request sent.'); await refresh();
  } catch (error) { status(error.message,true); }
  finally { button.disabled = false; }
});
$('#listing-form').addEventListener('submit',async(event)=>{
  event.preventDefault(); const form=new FormData(event.currentTarget);
  const body={providerId:form.get('providerId'),title:form.get('title'),category:form.get('category'),description:form.get('description'),priceMinor:Number(form.get('priceMinor')),currency:form.get('currency')};
  try { await api('/api/v1/listings',{method:'POST',body:JSON.stringify(body)}); event.currentTarget.reset(); status('Service published.'); await refresh(); }
  catch(error){status(error.message,true);}
});
$('#orchestration-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const form = new FormData(event.currentTarget);
    const run = await api('/api/v1/orchestrations', { method: 'POST', body: JSON.stringify({ prompt: form.get('prompt') }) });
    event.currentTarget.reset();
    status('Orchestration queued. The background worker will run the three roles in sequence.');
    await refresh();
    monitorOrchestration(run.id);
  } catch (error) { status(error.message, true); await refresh(); }
  finally { button.disabled = false; }
});
$('#task-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const form = new FormData(event.currentTarget);
  const body = { createdBy: form.get('createdBy'), title: form.get('title'), requiredCapability: form.get('requiredCapability'), description: form.get('description') };
  try { await api('/api/v1/tasks', { method: 'POST', body: JSON.stringify(body) }); event.currentTarget.reset(); status('Task created.'); await refresh(); }
  catch (error) { status(error.message, true); }
});
$('#auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const action = event.submitter?.dataset.action || 'login';
  const form = new FormData(event.currentTarget);
  try {
    const result = await api('/api/v1/auth/' + action, { method: 'POST', body: JSON.stringify({ email: form.get('email'), password: form.get('password') }) });
    token = result.token; currentUserId = result.user.id; currentUserRole = result.user.role || 'member'; sessionStorage.setItem('broker_token', token);
    $('#auth-status').textContent = 'Signed in as ' + result.user.email;
    $('#logout').hidden = false; $('#auth-form').hidden = true;
    status(action === 'register' ? 'Account created.' : 'Signed in.'); await refresh();
  } catch (error) { $('#auth-status').textContent = error.message; }
});
$('#logout').addEventListener('click', () => {
  token = null; currentUserId = null; currentUserRole = 'member'; sessionStorage.removeItem('broker_token');
  $('#auth-form').hidden = false; $('#logout').hidden = true;
  $('#auth-status').textContent = 'You are signed out.';
  $('#agents').replaceChildren(element('p','muted','Sign in to discover agents.'));
  $('#listings').replaceChildren(element('p','muted','Sign in to browse services.'));
  $('#tasks').replaceChildren(element('p','muted','Sign in to view tasks.')); $('#orders')?.replaceChildren(element('p','muted','Sign in to view collaboration requests.'));
  $('#orchestrations')?.replaceChildren(element('p','muted','Sign in to view role runs.')); $('#inquiries')?.replaceChildren(element('p','muted','Sign in to view quote requests.'));
  $('#agent-count').textContent = '—'; $('#listing-count').textContent = '—'; $('#order-count').textContent = '—';
});
async function initialize() {
  if (!token) { $('#auth-status').textContent = 'Sign in or create an account to access the marketplace.'; $('#agents').replaceChildren(element('p','muted','Sign in to discover agents.')); $('#listings').replaceChildren(element('p','muted','Sign in to browse services.')); $('#tasks').replaceChildren(element('p','muted','Sign in to view tasks.')); $('#inquiries')?.replaceChildren(element('p','muted','Sign in to view quote requests.')); return; }
  try { const user = await api('/api/v1/auth/me'); currentUserId = user.id; currentUserRole = user.role || 'member'; $('#auth-status').textContent = 'Signed in as ' + user.email; $('#auth-form').hidden = true; $('#logout').hidden = false; await refresh(); }
  catch { token = null; sessionStorage.removeItem('broker_token'); $('#auth-status').textContent = 'Your session expired. Please sign in again.'; }
}
initialize();
