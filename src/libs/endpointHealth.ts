import axios from 'axios';

// chain id of the WAX mainnet, to reject testnet or other chains' nodes
export const WAX_CHAIN_ID = '1064487b3cd1a897ce03ae5b6a865651747e2e152090f99c1d19d44e01aea5a4';

// endpoints slower than this are treated as offline - they'd be unusable for the real queries anyway
export const HEALTH_TIMEOUT_MS = 6000;

// a node whose head block is older than this is lagging behind the chain
const MAX_HEAD_BLOCK_AGE_MS = 2 * 60 * 1000;

export type EndpointStatus =
  { state: 'checking' } | { state: 'online'; latencyMs: number } | { state: 'offline'; reason: string };

export type EndpointCheck = (url: string, signal: AbortSignal) => Promise<EndpointStatus>;

function offlineReason(err: unknown): string {
  if (axios.isAxiosError(err)) {
    if (err.code === 'ECONNABORTED') {
      return 'timeout';
    }
    return err.response ? 'HTTP ' + err.response.status : 'unreachable';
  }
  return err instanceof Error ? err.message : 'unknown error';
}

// WAX chain API: get_info must answer for the WAX mainnet with a current head block
export const checkWaxEndpoint: EndpointCheck = async (url, signal) => {
  const start = performance.now();
  try {
    const response = await axios.post(url + '/v1/chain/get_info', {}, { signal: signal, timeout: HEALTH_TIMEOUT_MS });
    const latencyMs = Math.round(performance.now() - start);
    const info = response.data;
    if (info?.chain_id !== WAX_CHAIN_ID) {
      return { state: 'offline', reason: 'not WAX mainnet' };
    }
    // head_block_time is UTC without a time zone suffix
    const headBlockAge = Date.now() - Date.parse(String(info.head_block_time) + 'Z');
    if (!(headBlockAge < MAX_HEAD_BLOCK_AGE_MS)) {
      return { state: 'offline', reason: 'lagging behind' };
    }
    return { state: 'online', latencyMs: latencyMs };
  } catch (err: unknown) {
    return { state: 'offline', reason: offlineReason(err) };
  }
};

// AtomicAssets API: an actual (minimal) assets query must return a valid result
export const checkAtomicEndpoint: EndpointCheck = async (url, signal) => {
  const start = performance.now();
  try {
    const response = await axios.get(url + '/atomicassets/v1/assets?limit=1', {
      signal: signal,
      timeout: HEALTH_TIMEOUT_MS,
    });
    const latencyMs = Math.round(performance.now() - start);
    if (response.data?.success !== true || !Array.isArray(response.data?.data)) {
      return { state: 'offline', reason: 'invalid response' };
    }
    return { state: 'online', latencyMs: latencyMs };
  } catch (err: unknown) {
    return { state: 'offline', reason: offlineReason(err) };
  }
};

// Endpoint to use when the current one isn't (or no longer) online:
// the preferred default if it works, otherwise the fastest working one; undefined if none works (yet).
export function pickWorkingEndpoint(statuses: Record<string, EndpointStatus>, preferred: string): string | undefined {
  const preferredStatus = statuses[preferred];
  if (preferredStatus?.state === 'online') {
    return preferred;
  }
  let best: string | undefined;
  let bestLatency = Infinity;
  for (const [name, status] of Object.entries(statuses)) {
    if (status.state === 'online' && status.latencyMs < bestLatency) {
      best = name;
      bestLatency = status.latencyMs;
    }
  }
  return best;
}

// Order for the select box: working endpoints by latency, then the ones still being checked, then offline ones.
export function sortEndpointNames(statuses: Record<string, EndpointStatus>): string[] {
  const rank = (status: EndpointStatus) => (status.state === 'online' ? 0 : status.state === 'checking' ? 1 : 2);
  return Object.keys(statuses).sort((a, b) => {
    const sa = statuses[a];
    const sb = statuses[b];
    if (rank(sa) !== rank(sb)) {
      return rank(sa) - rank(sb);
    }
    if (sa.state === 'online' && sb.state === 'online') {
      return sa.latencyMs - sb.latencyMs;
    }
    return 0; // keep the configured order otherwise
  });
}

export function endpointLabel(name: string, status: EndpointStatus): string {
  switch (status.state) {
    case 'online':
      return `${name.trim()} (${status.latencyMs} ms)`;
    case 'checking':
      return `${name.trim()} - checking…`;
    case 'offline':
      return `${name.trim()} - offline (${status.reason})`;
  }
}
