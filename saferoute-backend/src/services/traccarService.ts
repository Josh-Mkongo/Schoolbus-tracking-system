/**
 * Server-side client for the Traccar REST API.
 *
 * Keep all Traccar-specific HTTP, authentication, and session behaviour in
 * this module. Application controllers should consume the typed methods below
 * rather than calling Traccar directly.
 */

type QueryValue = string | number | boolean | Date | undefined;

export interface TraccarDevice {
  id: number;
  name: string;
  uniqueId: string;
  status?: string;
  positionId?: number;
  lastUpdate?: string;
  attributes?: Record<string, unknown>;
}

export interface TraccarPosition {
  id: number;
  deviceId: number;
  protocol?: string;
  deviceTime: string;
  fixTime: string;
  serverTime: string;
  latitude: number;
  longitude: number;
  valid?: boolean;
  altitude?: number;
  speed: number;
  course: number;
  attributes?: Record<string, unknown>;
}

export interface TraccarTrip {
  deviceId: number;
  startTime: string;
  endTime: string;
  startAddress?: string;
  endAddress?: string;
  distance?: number;
  duration?: number;
  averageSpeed?: number;
  maxSpeed?: number;
}

export interface TraccarEvent {
  id: number;
  deviceId: number;
  positionId?: number;
  type: string;
  eventTime: string;
  attributes?: Record<string, unknown>;
}

export interface TraccarReportOptions {
  deviceId: number | number[];
  from: Date | string;
  to: Date | string;
}

export class TraccarServiceError extends Error {
  public readonly status?: number;
  public readonly endpoint?: string;
  public readonly cause?: unknown;

  constructor(message: string, options: { status?: number; endpoint?: string; cause?: unknown } = {}) {
    super(message);
    this.name = "TraccarServiceError";
    this.status = options.status;
    this.endpoint = options.endpoint;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

class TraccarService {
  private sessionCookie?: string;
  private sessionLogin?: Promise<void>;

  private get baseUrl(): string {
    const value = process.env.TRACCAR_URL?.trim().replace(/\/+$/, "");
    if (!value) throw new TraccarServiceError("TRACCAR_URL is not configured");
    return value;
  }

  private get apiToken(): string | undefined {
    return process.env.TRACCAR_API_TOKEN?.trim() || undefined;
  }

  private get credentials(): { username: string; password: string } {
    const username = process.env.TRACCAR_USERNAME?.trim();
    const password = process.env.TRACCAR_PASSWORD;
    if (!username || !password) {
      throw new TraccarServiceError(
        "Traccar credentials are not configured. Set TRACCAR_API_TOKEN or both TRACCAR_USERNAME and TRACCAR_PASSWORD."
      );
    }
    return { username, password };
  }

  private async createSession(): Promise<void> {
    if (this.apiToken) return;
    if (this.sessionLogin) return this.sessionLogin;

    this.sessionLogin = (async () => {
      const { username, password } = this.credentials;
      // Traccar's session endpoint calls this form field "email" even when
      // the deployment's login identifier is configured as a username.
      const body = new URLSearchParams({ email: username, password });
      let response: Response;

      try {
        response = await fetch(`${this.baseUrl}/api/session`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: body.toString(),
        });
      } catch (cause) {
        throw new TraccarServiceError("Unable to connect to Traccar", { endpoint: "/api/session", cause });
      }

      if (!response.ok) {
        throw new TraccarServiceError("Traccar authentication failed", {
          status: response.status,
          endpoint: "/api/session",
        });
      }

      const cookie = response.headers.get("set-cookie");
      if (!cookie) {
        throw new TraccarServiceError("Traccar did not return a session cookie", { endpoint: "/api/session" });
      }

      this.sessionCookie = cookie.split(";")[0];
    })();

    try {
      await this.sessionLogin;
    } finally {
      this.sessionLogin = undefined;
    }
  }

  private buildUrl(path: string, query: Record<string, QueryValue | QueryValue[]> = {}): string {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(query)) {
      const values = Array.isArray(value) ? value : [value];
      for (const item of values) {
        if (item === undefined) continue;
        url.searchParams.append(key, item instanceof Date ? item.toISOString() : String(item));
      }
    }
    return url.toString();
  }

  private async request<T>(path: string, query?: Record<string, QueryValue | QueryValue[]>, retried = false): Promise<T> {
    if (!this.apiToken && !this.sessionCookie) await this.createSession();

    const headers = new Headers({ Accept: "application/json" });
    if (this.apiToken) headers.set("Authorization", `Bearer ${this.apiToken}`);
    else if (this.sessionCookie) headers.set("Cookie", this.sessionCookie);

    let response: Response;
    try {
      response = await fetch(this.buildUrl(path, query), { headers });
    } catch (cause) {
      throw new TraccarServiceError("Unable to connect to Traccar", { endpoint: path, cause });
    }

    // A cookie-backed Traccar session can expire. Log in once more and replay
    // the original request; API tokens are immutable configuration and should
    // instead surface their authentication error immediately.
    if (response.status === 401 && !this.apiToken && !retried) {
      this.sessionCookie = undefined;
      await this.createSession();
      return this.request<T>(path, query, true);
    }

    if (!response.ok) {
      throw new TraccarServiceError(`Traccar request failed (${response.status})`, {
        status: response.status,
        endpoint: path,
      });
    }

    try {
      return await response.json() as T;
    } catch (cause) {
      throw new TraccarServiceError("Traccar returned an invalid JSON response", { endpoint: path, cause });
    }
  }

  getDevices(): Promise<TraccarDevice[]> {
    return this.request<TraccarDevice[]>("/api/devices");
  }

  getLatestPositions(deviceId?: number | number[]): Promise<TraccarPosition[]> {
    return this.request<TraccarPosition[]>("/api/positions", deviceId === undefined ? undefined : { deviceId });
  }

  getTrips(options: TraccarReportOptions): Promise<TraccarTrip[]> {
    return this.request<TraccarTrip[]>("/api/reports/trips", {
      deviceId: options.deviceId,
      from: options.from,
      to: options.to,
    });
  }

  getEvents(options: TraccarReportOptions): Promise<TraccarEvent[]> {
    return this.request<TraccarEvent[]>("/api/reports/events", {
      deviceId: options.deviceId,
      from: options.from,
      to: options.to,
    });
  }
}

export const traccarService = new TraccarService();

export default traccarService;
