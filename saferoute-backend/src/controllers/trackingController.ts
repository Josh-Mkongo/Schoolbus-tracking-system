import { Response } from "express";
import pool from "../config/db";
import { AuthRequest } from "../middleware/auth";
import { TraccarPosition, TraccarServiceError, traccarService } from "../services/traccarService";

interface BusTrackingRecord {
  id: number;
  plate_number: string;
  model: string | null;
  driver_id: number | null;
  driver_name: string | null;
  route_id: number | null;
  route_name: string | null;
  traccar_device_id: number | string | null;
  trip_id: number | null;
  trip_status: string | null;
}

function accessFilter(req: AuthRequest): { clause: string; params: number[] } {
  if (req.user!.role === "driver") return { clause: " AND b.driver_id = ?", params: [req.user!.userId] };
  if (req.user!.role === "parent") {
    return {
      clause: " AND EXISTS (SELECT 1 FROM students s WHERE s.bus_id = b.id AND s.parent_id = ? AND s.is_active = TRUE)",
      params: [req.user!.userId],
    };
  }
  return { clause: "", params: [] };
}

async function getAccessibleBus(req: AuthRequest, busId: string | string[]): Promise<BusTrackingRecord | undefined> {
  const access = accessFilter(req);
  const id = Array.isArray(busId) ? busId[0] : busId;
  if (!id) return undefined;
  const [rows] = await pool.query(`
    SELECT b.id, b.plate_number, b.model, b.driver_id, b.traccar_device_id,
           u.name AS driver_name, r.id AS route_id, r.name AS route_name,
           t.id AS trip_id, t.status AS trip_status
    FROM buses b
    LEFT JOIN users u ON b.driver_id = u.id
    LEFT JOIN bus_routes br ON br.bus_id = b.id
    LEFT JOIN routes r ON br.route_id = r.id
    LEFT JOIN trips t ON t.bus_id = b.id AND t.status = 'in_progress'
    WHERE b.id = ? AND b.is_active = TRUE${access.clause}
    LIMIT 1
  `, [id, ...access.params]);
  return (rows as BusTrackingRecord[])[0];
}

async function getAccessibleMappedBuses(req: AuthRequest): Promise<BusTrackingRecord[]> {
  const access = accessFilter(req);
  const [rows] = await pool.query(`
    SELECT b.id, b.plate_number, b.model, b.driver_id, b.traccar_device_id,
           u.name AS driver_name, r.id AS route_id, r.name AS route_name,
           t.id AS trip_id, t.status AS trip_status
    FROM buses b
    LEFT JOIN users u ON b.driver_id = u.id
    LEFT JOIN bus_routes br ON br.bus_id = b.id
    LEFT JOIN routes r ON br.route_id = r.id
    LEFT JOIN trips t ON t.bus_id = b.id AND t.status = 'in_progress'
    WHERE b.is_active = TRUE AND b.traccar_device_id IS NOT NULL${access.clause}
    ORDER BY b.id
  `, access.params);
  return rows as BusTrackingRecord[];
}

function toLocation(position: TraccarPosition, bus: BusTrackingRecord) {
  const attributes = position.attributes || {};
  const battery = [attributes.batteryLevel, attributes.battery, attributes.charge]
    .find(value => typeof value === "number");
  return {
    bus_id: bus.id,
    trip_id: bus.trip_id,
    trip_status: bus.trip_status,
    traccar_device_id: Number(bus.traccar_device_id),
    latitude: position.latitude,
    longitude: position.longitude,
    speed_kmh: Math.round(position.speed * 1.852 * 100) / 100, // Traccar speed is knots
    heading_deg: position.course,
    recorded_at: position.fixTime,
    gps_status: position.valid === false ? "No GPS fix" : "GPS fix",
    ignition: typeof attributes.ignition === "boolean" ? attributes.ignition : null,
    battery: typeof battery === "number" ? battery : null,
  };
}

function sendTrackingError(res: Response, error: unknown): void {
  if (error instanceof TraccarServiceError) {
    console.error("Traccar tracking error:", error.message, error.endpoint, error.status);
    res.status(502).json({ error: "Live tracking service is unavailable" });
    return;
  }
  console.error("Tracking endpoint error:", error);
  res.status(500).json({ error: "Internal server error" });
}

interface LiveBusData {
  bus: BusTrackingRecord;
  device_status: string;
  location: ReturnType<typeof toLocation> | null;
}

async function getLiveBusData(req: AuthRequest): Promise<LiveBusData[]> {
  const buses = await getAccessibleMappedBuses(req);
  const deviceIds = buses.map(bus => Number(bus.traccar_device_id));
  if (!deviceIds.length) return [];

  const [positions, devices] = await Promise.all([
    traccarService.getLatestPositions(deviceIds),
    traccarService.getDevices(),
  ]);
  const positionsByDevice = new Map(positions.map(position => [position.deviceId, position]));
  const devicesById = new Map(devices.map(device => [device.id, device]));

  return buses.map(bus => {
    const deviceId = Number(bus.traccar_device_id);
    const position = positionsByDevice.get(deviceId);
    return {
      bus,
      device_status: devicesById.get(deviceId)?.status || "unknown",
      location: position ? toLocation(position, bus) : null,
    };
  });
}

export async function getLiveBuses(req: AuthRequest, res: Response): Promise<void> {
  try {
    const liveBuses = await getLiveBusData(req);
    res.json(liveBuses.map(({ bus, device_status, location }) => {
      return {
        id: bus.id,
        plate_number: bus.plate_number,
        model: bus.model,
        driver_name: bus.driver_name,
        route_id: bus.route_id,
        route_name: bus.route_name,
        trip_id: bus.trip_id,
        trip_status: bus.trip_status,
        traccar_device_id: Number(bus.traccar_device_id),
        device_status,
        location,
      };
    }));
  } catch (error) {
    sendTrackingError(res, error);
  }
}

export async function getBusLocation(req: AuthRequest, res: Response): Promise<void> {
  try {
    const bus = await getAccessibleBus(req, req.params.id);
    if (!bus) { res.status(404).json({ error: "Bus not found" }); return; }
    if (!bus.traccar_device_id) {
      // Preserve the current browser-GPS flow for buses that have not yet
      // been linked to a physical tracker. Linked buses always use Traccar.
      const [rows] = await pool.query(`
        SELECT g.latitude, g.longitude, g.speed_kmh, g.heading_deg, g.logged_at,
               t.id AS trip_id, t.status AS trip_status
        FROM gps_logs g
        JOIN trips t ON g.trip_id = t.id
        WHERE g.bus_id = ?
        ORDER BY g.logged_at DESC
        LIMIT 1
      `, [bus.id]);
      const legacyLocation = (rows as unknown[])[0];
      if (!legacyLocation) { res.status(404).json({ error: "No location data found" }); return; }
      res.json(legacyLocation);
      return;
    }

    const [positions, devices] = await Promise.all([
      traccarService.getLatestPositions(Number(bus.traccar_device_id)),
      traccarService.getDevices(),
    ]);
    const position = positions.find(item => item.deviceId === Number(bus.traccar_device_id));
    if (!position) { res.status(404).json({ error: "No location data found" }); return; }
    res.json({
      ...toLocation(position, bus),
      device_status: devices.find(device => device.id === Number(bus.traccar_device_id))?.status || "unknown",
    });
  } catch (error) {
    sendTrackingError(res, error);
  }
}

export async function getBusHistory(req: AuthRequest, res: Response): Promise<void> {
  try {
    const bus = await getAccessibleBus(req, req.params.id);
    if (!bus) { res.status(404).json({ error: "Bus not found" }); return; }
    if (!bus.traccar_device_id) {
      res.status(409).json({ error: "No Traccar device is linked to this bus" });
      return;
    }

    const from = typeof req.query.from === "string" ? new Date(req.query.from) : new Date(Date.now() - 24 * 60 * 60 * 1000);
    const to = typeof req.query.to === "string" ? new Date(req.query.to) : new Date();
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
      res.status(400).json({ error: "Provide valid ISO-8601 from and to values, with from before to" });
      return;
    }

    const trips = await traccarService.getTrips({ deviceId: Number(bus.traccar_device_id), from, to });
    res.json({ bus_id: bus.id, traccar_device_id: Number(bus.traccar_device_id), from: from.toISOString(), to: to.toISOString(), trips });
  } catch (error) {
    sendTrackingError(res, error);
  }
}

export async function getLiveDashboard(req: AuthRequest, res: Response): Promise<void> {
  try {
    const liveBuses = await getLiveBusData(req);
    const dashboardBuses = liveBuses.map(({ bus, device_status, location }) => {
      return {
        id: bus.id,
        plate_number: bus.plate_number,
        driver_name: bus.driver_name,
        route_name: bus.route_name,
        trip_id: bus.trip_id,
        traccar_device_id: Number(bus.traccar_device_id),
        device_status,
        location,
      };
    });

    res.json({
      totals: {
        mapped_buses: dashboardBuses.length,
        online_devices: dashboardBuses.filter(bus => bus.device_status === "online").length,
        buses_with_positions: dashboardBuses.filter(bus => bus.location !== null).length,
        active_trips: dashboardBuses.filter(bus => bus.trip_id !== null).length,
      },
      buses: dashboardBuses,
    });
  } catch (error) {
    sendTrackingError(res, error);
  }
}
