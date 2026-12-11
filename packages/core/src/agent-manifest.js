const SCHEMA_VERSION = '1.0';
const PROTOCOL = 'broker-ucp/1';

export function createAgentManifest(agent) {
  if (!agent || typeof agent.id !== 'string' || !agent.id.trim()) {
    throw new TypeError('agent id is required');
  }
  if (agent.status !== 'active') {
    throw new TypeError('only active agents can publish a manifest');
  }
  const capabilities = Array.isArray(agent.capabilities)
    ? [...new Set(agent.capabilities.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()))].sort()
    : [];
  return {
    schemaVersion: SCHEMA_VERSION,
    protocol: PROTOCOL,
    agent: {
      id: agent.id,
      name: String(agent.name ?? ''),
      description: String(agent.description ?? '')
    },
    capabilities,
    discovery: {
      profile: '/api/v1/agents',
      manifest: `/api/v1/agents/${encodeURIComponent(agent.id)}/manifest`
    },
    security: {
      commerceActionsRequirePrincipalAuthorization: true,
      readOnlyDiscovery: true
    }
  };
}
