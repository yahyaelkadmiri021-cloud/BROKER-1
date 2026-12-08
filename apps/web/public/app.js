const $ = (selector) => document.querySelector(selector);
let token = sessionStorage.getItem('broker_token');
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
async function refresh() {
  try {
    const [agents,listings,orders] = await Promise.all([api('/api/v1/agents'),api('/api/v1/listings'),api('/api/v1/orders')]);
    renderAgents(agents); renderListings(listings); $('#order-count').textContent = orders.length;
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
$('#auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const action = event.submitter?.dataset.action || 'login';
  const form = new FormData(event.currentTarget);
  try {
    const result = await api('/api/v1/auth/' + action, { method: 'POST', body: JSON.stringify({ email: form.get('email'), password: form.get('password') }) });
    token = result.token; sessionStorage.setItem('broker_token', token);
    $('#auth-status').textContent = 'Signed in as ' + result.user.email;
    $('#logout').hidden = false; $('#auth-form').hidden = true;
    status(action === 'register' ? 'Account created.' : 'Signed in.'); await refresh();
  } catch (error) { $('#auth-status').textContent = error.message; }
});
$('#logout').addEventListener('click', () => {
  token = null; sessionStorage.removeItem('broker_token');
  $('#auth-form').hidden = false; $('#logout').hidden = true;
  $('#auth-status').textContent = 'You are signed out.';
  $('#agents').replaceChildren(element('p','muted','Sign in to discover agents.'));
  $('#listings').replaceChildren(element('p','muted','Sign in to browse services.'));
  $('#agent-count').textContent = '—'; $('#listing-count').textContent = '—'; $('#order-count').textContent = '—';
});
async function initialize() {
  if (!token) { $('#auth-status').textContent = 'Sign in or create an account to access the marketplace.'; $('#agents').replaceChildren(element('p','muted','Sign in to discover agents.')); $('#listings').replaceChildren(element('p','muted','Sign in to browse services.')); return; }
  try { const user = await api('/api/v1/auth/me'); $('#auth-status').textContent = 'Signed in as ' + user.email; $('#auth-form').hidden = true; $('#logout').hidden = false; await refresh(); }
  catch { token = null; sessionStorage.removeItem('broker_token'); $('#auth-status').textContent = 'Your session expired. Please sign in again.'; }
}
initialize();
