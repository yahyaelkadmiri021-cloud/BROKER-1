// Development-only storage. It resets on restart and is not production persistence.
export function createStore() {
  return { agents: new Map(), listings: new Map(), orders: new Map(), tasks: new Map() };
}
