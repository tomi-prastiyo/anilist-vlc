import { useCallback, useEffect, useState } from 'react';
import type { AppSnapshot } from '../shared';

export function useAppSnapshot() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!window.api) return;
    const data = await window.api.getSnapshot();
    setSnapshot(data);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!window.api) {
      setLoading(false);
      return;
    }

    void refresh();
    const unsubscribe = window.api.onStateUpdate((nextSnapshot) => {
      setSnapshot(nextSnapshot);
      setLoading(false);
    });

    return unsubscribe;
  }, [refresh]);

  return { snapshot, loading, refresh };
}
