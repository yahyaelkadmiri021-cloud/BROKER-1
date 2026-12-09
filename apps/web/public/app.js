const $ = (selector) => document.querySelector(selector);
let token = sessionStorage.getItem('broker_token');
let currentUserId = null;
let currentUserRole = null;
let currentTasks = [];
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
function renderAgents(agents) {
  const root = $('#agents'); root.replaceChildren();
  $('#agent-count').textContent = agents.length;
  if (!agents.length) { root.append(element('p','muted','No active agents found.')); return; }
  for (const agent of agents) {
    const card = element('article','result');
    card.append(element('strong','',agent.name), element('p','',agent.description || 'No description supplied.'));
    const chips = element('div','chips');
    for (const capability of agent.capabilities || []) chips.append(element('span','chip',capability));
    chips.append(element('span','chip',`ID: ${agent.id}`));
    card.append(chips); root.append(card);
  }
}
function renderListings(listings) {
  const root = $('#listings'); root.replaceChildren();
  $('#listing-count').textContent = listings.length;
  if (!listings.length) { root.append(element('p','muted','No published services yet.')); return; }
  for (const listing of listings) {
    const card = element('article','result');
    card.append(element('strong','',listing.title), element('p','',listing.description));
    card.append(element('p','muted',`${listing.category} · ${(listing.priceMinor / 100).toFixed(2)} ${listing.currency} · Provider: ${listing.providerId}`));
    root.append(card);
  }
}
function renderSuppliers(suppliers) {
  const root = $('#suppliers');
  if (!root) return;
  root.replaceChildren();
  if (!suppliers.length) { root.append(element('p', 'muted', 'No supplier applications yet.')); return; }
  for (const supplier of suppliers) {
    const card = element('article', 'result');
    card.append(element('strong', '', supplier.name), element('p', '', supplier.description || supplier.category));
    card.append(element('p', 'muted', `Status: ${supplier.status} · Verification: ${supplier.verificationStatus} · ID: ${supplier.id}`));
    const use = element('button', 'button secondary', 'Use supplier ID for new offer');
    use.type = 'button';
    use.addEventListener('click', () => {
      const field = $('#offer-form [name="supplierId"]');
      if (field) field.value = supplier.id;
    });
    card.append(use);
    if (currentUserRole === 'admin' && supplier.status === 'pending_review') {
      const verify = element('button', 'button', 'Verify supplier');
      verify.type = 'button';
      verify.addEventListener('click', async () => {
        verify.disabled = true;
        try {
          await api('/api/v1/suppliers/' + encodeURIComponent(supplier.id) + '/verify', { method: 'POST' });
          status('Supplier verified and activated.');
          await refresh();
        } catch (error) { verify.disabled = false; status(error.message, true); }
      });
      card.append(verify);
    }
    root.append(card);
  }
}
function renderOffers(offers) {
  const root = $('#offers');
  if (!root) return;
  root.replaceChildren();
  if (!offers.length) { root.append(element('p', 'muted', 'No offers yet. New offers start as drafts until supplier verification.')); return; }
  for (const offer of offers) {
    const card = element('article', 'result');
    card.append(element('strong', '', offer.title), element('p', '', offer.description));
    card.append(element('p', 'muted', `${offer.offerType} · ${(offer.priceMinor / 100).toFixed(2)} ${offer.currency} · ${offer.status} · ${offer.availabilityStatus}`));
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
async function refresh() {
  try {
    const [agents,listings,orders,tasks,orchestrations,suppliers,offers] = await Promise.all([api('/api/v1/agents'),api('/api/v1/listings'),api('/api/v1/orders'),api('/api/v1/tasks'),api('/api/v1/orchestrations'),api('/api/v1/suppliers'),api('/api/v1/offers?mine=true')]);
    renderAgents(agents); renderListings(listings); renderTasks(tasks); renderOrchestrations(orchestrations); renderSuppliers(suppliers); renderOffers(offers); $('#order-count').textContent = orders.length;
    status('Marketplace data refreshed.');
  } catch (error) { status(error.message, true); }
}
$('#refresh').addEventListener('click',refresh);
$('#agent-search').addEventListener('submit',async(event)=>{
  event.preventDefault();
  try { const q=$('#agent-query').value.trim(); renderAgents(await api('/api/v1/agents'+(q?'?q='+encodeURIComponent(q):''))); }
  catch(error){status(error.message,true);}
});
$('#agent-form').addEventListener('submit',async(event)=>{
  event.preventDefault(); const form=new FormData(event.currentTarget);
  const body={name:form.get('name'),ownerId:form.get('ownerId') || 'current-user',description:form.get('description'),capabilities:String(form.get('capabilities')).split(',').map(x=>x.trim()).filter(Boolean)};
  try { await api('/api/v1/agents',{method:'POST',body:JSON.stringify(body)}); event.currentTarget.reset(); status('Agent registered.'); await refresh(); }
  catch(error){status(error.message,true);}
});
$('#listing-form').addEventListener('submit',async(event)=>{
  event.preventDefault(); const form=new FormData(event.currentTarget);
  const body={providerId:form.get('providerId'),title:form.get('title'),category:form.get('category'),description:form.get('description'),priceMinor:Number(form.get('priceMinor')),currency:form.get('currency')};
  try { await api('/api/v1/listings',{method:'POST',body:JSON.stringify(body)}); event.currentTarget.reset(); status('Service published.'); await refresh(); }
  catch(error){status(error.message,true);}
});
$('#supplier-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const body = {
    name: form.get('name'), category: form.get('category'),
    countryCode: String(form.get('countryCode')).trim().toUpperCase(),
    serviceAreas: String(form.get('serviceAreas')).split(',').map(x => x.trim()).filter(Boolean),
    description: form.get('description')
  };
  try {
    const supplier = await api('/api/v1/suppliers', { method: 'POST', body: JSON.stringify(body) });
    event.currentTarget.reset();
    $('#offer-form [name="supplierId"]').value = supplier.id;
    status('Supplier application submitted. Verification is required before offers can be published.');
    await refresh();
  } catch (error) { status(error.message, true); }
});
$('#offer-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const body = {
    supplierId: form.get('supplierId'), title: form.get('title'), category: form.get('category'),
    description: form.get('description'), offerType: form.get('offerType'),
    priceMinor: Number(form.get('priceMinor')), currency: String(form.get('currency')).trim().toUpperCase(),
    fulfillmentType: form.get('fulfillmentType'), availabilityStatus: 'request_confirmation'
  };
  try {
    await api('/api/v1/offers', { method: 'POST', body: JSON.stringify(body) });
    event.currentTarget.reset();
    status('Offer saved as a draft. It can be published after supplier verification.');
    await refresh();
  } catch (error) { status(error.message, true); }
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
    token = result.token; currentUserId = result.user.id; currentUserRole = result.user.role; sessionStorage.setItem('broker_token', token);
    $('#auth-status').textContent = 'Signed in as ' + result.user.email;
    $('#logout').hidden = false; $('#auth-form').hidden = true;
    status(action === 'register' ? 'Account created.' : 'Signed in.'); await refresh();
  } catch (error) { $('#auth-status').textContent = error.message; }
});
$('#logout').addEventListener('click', () => {
  token = null; currentUserId = null; currentUserRole = null; sessionStorage.removeItem('broker_token');
  $('#auth-form').hidden = false; $('#logout').hidden = true;
  $('#auth-status').textContent = 'You are signed out.';
  $('#agents').replaceChildren(element('p','muted','Sign in to discover agents.'));
  $('#listings').replaceChildren(element('p','muted','Sign in to browse services.'));
  $('#tasks').replaceChildren(element('p','muted','Sign in to view tasks.'));
  $('#orchestrations')?.replaceChildren(element('p','muted','Sign in to view role runs.'));
  $('#suppliers')?.replaceChildren(element('p','muted','Sign in to manage suppliers.'));
  $('#offers')?.replaceChildren(element('p','muted','Sign in to manage offers.'));
  $('#agent-count').textContent = '—'; $('#listing-count').textContent = '—'; $('#order-count').textContent = '—';
});
async function initialize() {
  if (!token) { $('#auth-status').textContent = 'Sign in or create an account to access the marketplace.'; $('#agents').replaceChildren(element('p','muted','Sign in to discover agents.')); $('#listings').replaceChildren(element('p','muted','Sign in to browse services.')); $('#tasks').replaceChildren(element('p','muted','Sign in to view tasks.')); $('#suppliers')?.replaceChildren(element('p','muted','Sign in to manage suppliers.')); $('#offers')?.replaceChildren(element('p','muted','Sign in to manage offers.')); return; }
  try { const user = await api('/api/v1/auth/me'); currentUserId = user.id; currentUserRole = user.role; $('#auth-status').textContent = 'Signed in as ' + user.email; $('#auth-form').hidden = true; $('#logout').hidden = false; await refresh(); }
  catch { token = null; sessionStorage.removeItem('broker_token'); $('#auth-status').textContent = 'Your session expired. Please sign in again.'; }
}
initialize();
