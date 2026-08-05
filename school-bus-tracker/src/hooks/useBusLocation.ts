import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

export interface BusLocation {
  latitude: number;
  longitude: number;
  speed_kmh?: number;
  heading_deg?: number;
  recorded_at?: string;
  logged_at?: string;
  device_status?: string;
  gps_status?: string;
  ignition?: boolean | null;
  battery?: number | null;
}

/** Polls SafeRoute's backend only; browser code never contacts Traccar. */
export function useBusLocation(busId: number | null, refreshMs = 7000) {
  const [location, setLocation] = useState<BusLocation | null>(null);
  const [gpsUnavailable, setGpsUnavailable] = useState(false);

  useEffect(() => {
    if (!busId) {
      setLocation(null);
      setGpsUnavailable(false);
      return;
    }

    let active = true;
    const load = async () => {
      try {
        const response = await apiFetch(`/api/buses/${busId}/location`);
        if (!response.ok) {
          if (active && response.status >= 500) setGpsUnavailable(true);
          return;
        }
        const data = await response.json() as BusLocation;
        if (active && Number.isFinite(Number(data.latitude)) && Number.isFinite(Number(data.longitude))) {
          setLocation(data);
          setGpsUnavailable(false);
        }
      } catch {
        // Keep the last good coordinate visible while the next poll retries.
        if (active) setGpsUnavailable(true);
      }
    };

    void load();
    const interval = window.setInterval(() => void load(), refreshMs);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [busId, refreshMs]);

  return { location, gpsUnavailable };
}
