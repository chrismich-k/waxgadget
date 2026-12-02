import { useCallback, useEffect, useState } from 'react';
import type { EndpointCheck, EndpointStatus } from '@/libs/endpointHealth';

function allChecking(endpoints: Record<string, string>): Record<string, EndpointStatus> {
  return Object.fromEntries(Object.keys(endpoints).map((name) => [name, { state: 'checking' } as EndpointStatus]));
}

// Checks all endpoints in parallel on mount (and on rescan) and returns their status by name.
// endpoints and check must be stable references (e.g. module-level constants).
export function useEndpointHealth(endpoints: Record<string, string>, check: EndpointCheck) {
  const [statuses, setStatuses] = useState<Record<string, EndpointStatus>>(() => allChecking(endpoints));
  const [scanId, setScanId] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    for (const [name, url] of Object.entries(endpoints)) {
      check(url, controller.signal).then((status) => {
        // ignore results of a scan that was replaced or of an unmounted component
        if (!controller.signal.aborted) {
          setStatuses((prev) => ({ ...prev, [name]: status }));
        }
      });
    }
    return () => controller.abort();
  }, [endpoints, check, scanId]);

  const rescan = useCallback(() => {
    setStatuses(allChecking(endpoints));
    setScanId((id) => id + 1);
  }, [endpoints]);

  const values = Object.values(statuses);
  return {
    statuses,
    rescan,
    isScanning: values.some((status) => status.state === 'checking'),
    onlineCount: values.filter((status) => status.state === 'online').length,
    totalCount: values.length,
  };
}
