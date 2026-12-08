const transitions = {
  open: new Set(['assigned', 'cancelled']),
  assigned: new Set(['in_progress', 'open', 'cancelled']),
  in_progress: new Set(['completed', 'failed', 'cancelled']),
  failed: new Set(['open', 'cancelled']),
  completed: new Set(),
  cancelled: new Set()
};
export function createTask({ id, title, description, requiredCapability, createdBy, createdAt = new Date().toISOString() }) {
  for (const [key, value] of Object.entries({ id, title, description, requiredCapability, createdBy })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${key} is required`);
  }
  return { id, title: title.trim(), description: description.trim(), requiredCapability, createdBy, assignedTo: null, status: 'open', createdAt, updatedAt: createdAt, events: [] };
}
export function assignTask(task, agent, at = new Date().toISOString()) {
  if (task.status !== 'open') throw new Error('task is not open');
  if (!agent || agent.status !== 'active') throw new Error('agent is not active');
  if (!agent.capabilities.includes(task.requiredCapability)) throw new Error('agent lacks required capability');
  const event = { type: 'task.assigned', from: null, to: agent.id, at };
  return { ...task, assignedTo: agent.id, status: 'assigned', updatedAt: at, events: [...task.events, event] };
}
export function transitionTask(task, nextStatus, actorId, at = new Date().toISOString()) {
  if (!actorId || actorId !== task.assignedTo) throw new Error('only the assigned agent may update this task');
  if (!transitions[task.status]?.has(nextStatus)) throw new Error(`invalid task transition: ${task.status} -> ${nextStatus}`);
  const updated = { ...task, status: nextStatus, updatedAt: at };
  if (nextStatus === 'open') updated.assignedTo = null;
  updated.events = [...task.events, { type: 'task.status_changed', from: task.status, to: nextStatus, actorId, at }];
  return updated;
}
