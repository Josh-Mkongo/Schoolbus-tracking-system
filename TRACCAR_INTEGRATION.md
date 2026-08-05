# Traccar Integration

SafeRoute remains the system of record for users, buses, students, trips, routes, alerts, and its user interface. Traccar is used only to receive and expose tracker telemetry. Browsers never connect to Traccar directly.

## Architecture

```text
Teltonika FMB125
  -> Traccar (Google Cloud VM)
  -> SafeRoute Express backend (Render)
  -> SafeRoute Next.js frontend (Vercel)
```

The backend uses `saferoute-backend/src/services/traccarService.ts` as the only Traccar HTTP client. It manages API-token or session authentication, retries a session once after a `401`, and returns typed device, position, trip, and event data. `trackingController.ts` maps that data to SafeRoute buses through `buses.traccar_device_id`.

For map updates, the frontend polls SafeRoute's `GET /api/buses/:id/location` every seven seconds. It never exposes Traccar URLs, credentials, tokens, or cookies to a client.

## Environment variables

Configure these on the **SafeRoute backend** in Render (and in a local `saferoute-backend/.env` for development):

```env
TRACCAR_URL=https://tracking.example.com
TRACCAR_USERNAME=tracker-service-account@example.com
TRACCAR_PASSWORD=replace-with-a-secret
```

`TRACCAR_URL` has no trailing slash. It must be reachable from Render; do not use a private VM address unless Render has network access to it.

An API token is preferred for server-to-server deployments and can be used instead of username/password sessions:

```env
TRACCAR_API_TOKEN=replace-with-a-secret-token
```

Never use `NEXT_PUBLIC_` variables for any Traccar value and never commit actual credentials. The template is in `saferoute-backend/env.example`.

## Bus-to-device link

Each SafeRoute bus can be linked to exactly one Traccar device using the nullable `buses.traccar_device_id` field. The field is unique, so a tracker cannot accidentally be assigned to two buses. Buses without a value remain supported and retain the existing browser-GPS location fallback.

For a new database, `schema.sql` includes the column. For an existing Aiven MySQL 8+ database, run this migration once:

```bash
mysql -h <host> -P <port> -u <user> -p <database> < saferoute-backend/migrations/001_add_traccar_device_id.sql
```

Then set the bus's `traccar_device_id` to the numeric device `id` returned by Traccar's devices API. This is Traccar's internal device ID, not the Teltonika IMEI.

## SafeRoute API endpoints

All endpoints require SafeRoute JWT authentication. They expose SafeRoute data only and do not proxy Traccar credentials.

| Endpoint | Roles | Purpose |
| --- | --- | --- |
| `GET /api/live-buses` | admin, driver, parent | Live data for mapped buses the current user can access. |
| `GET /api/buses/:id/location` | admin, driver, parent | Latest mapped Traccar position, device status, speed, GPS fix, ignition, and battery when supplied. Unlinked buses use the legacy GPS-log fallback. |
| `GET /api/buses/:id/history?from=<ISO>&to=<ISO>` | admin, driver, parent | Traccar trip report for a linked bus; defaults to the past 24 hours. |
| `GET /api/dashboard/live` | admin | Fleet live summary and mapped buses. |

Parents and drivers are limited to their assigned buses. Administrators can view all active buses.

## Deployment

1. Confirm the Teltonika tracker is online and reporting positions in Traccar.
2. Deploy the backend with the Traccar environment variables above.
3. Run `001_add_traccar_device_id.sql` against Aiven before assigning device IDs.
4. Link each bus to the matching Traccar numeric device ID through the SafeRoute bus API or administration workflow.
5. Deploy the frontend. It needs only `NEXT_PUBLIC_BACKEND_URL`; no Traccar configuration belongs in Vercel.
6. Verify a signed-in admin can call `/api/buses/<busId>/location` and see current coordinates.

Use HTTPS for the Traccar REST endpoint when it is reachable over the public internet. Restrict Traccar and VM firewall access to trusted sources where possible.

## Troubleshooting

| Symptom | Checks |
| --- | --- |
| `GPS temporarily unavailable` in a map | Verify Render can reach `TRACCAR_URL`, credentials/token are valid, and Traccar is running. SafeRoute stays online and retries on the next poll. |
| `No Traccar device is linked to this bus` | Run the migration and set `traccar_device_id` for the SafeRoute bus. |
| Map does not move | Verify the device is online in Traccar, its numeric device ID matches the bus link, and `/api/buses/:id/location` returns recent `recorded_at` data. |
| `401` from Traccar | Rotate the token or correct username/password. Session authentication automatically re-authenticates once per expired session. |
| Battery or ignition is blank | These fields depend on attributes sent by the tracker and configured in Traccar; SafeRoute intentionally renders them as unavailable when absent. |

Backend Traccar errors are converted to a controlled `502` response. They do not terminate the Express process. The frontend keeps the last known marker visible and displays `GPS temporarily unavailable` while retries continue.

## Future improvements

- Replace polling with a backend Traccar socket consumer that continues to broadcast through SafeRoute Socket.IO.
- Add an administrator-only device-assignment control that lists unassigned Traccar devices.
- Persist selected Traccar position samples to `gps_logs` for unified SafeRoute trip history and reporting.
- Add freshness thresholds and alerts for stale/offline trackers.
- Store battery units and richer Teltonika telemetry after confirming the deployed tracker attribute names.
