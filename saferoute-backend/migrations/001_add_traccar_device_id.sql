-- MySQL 8+ / Aiven migration for existing SafeRoute databases.
-- Nullable so existing buses and all current functionality continue to work
-- until a Traccar device is explicitly linked.
ALTER TABLE buses
  ADD COLUMN IF NOT EXISTS traccar_device_id BIGINT UNSIGNED NULL AFTER driver_id,
  ADD UNIQUE INDEX IF NOT EXISTS uq_buses_traccar_device_id (traccar_device_id);
