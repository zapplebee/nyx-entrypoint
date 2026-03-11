import { readFileSync } from "fs";
import { join } from "path";

const html = readFileSync(join(import.meta.dir, "index.html"), "utf8");

const {
  SKYLIGHT_EMAIL,
  SKYLIGHT_PASSWORD,
  SKYLIGHT_FRAME_ID,
  SKYLIGHT_TZ = "America/Chicago",
} = process.env;

// --- Skylight auth cache ---
let authToken: string | null = null;
let authExpiry = 0;

async function getAuth(): Promise<string> {
  if (authToken && Date.now() < authExpiry) return authToken;

  const res = await fetch("https://app.ourskylight.com/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: SKYLIGHT_EMAIL,
      password: SKYLIGHT_PASSWORD,
      name: "", phone: "",
      resettingPassword: "false",
      textMeTheApp: "true",
      agreedToMarketing: "true",
    }),
  });

  const data = await res.json();
  const userId = data.data?.id;
  const userToken = data.data?.attributes?.token;
  if (!userId || !userToken) throw new Error("Skylight auth failed");

  authToken = Buffer.from(`${userId}:${userToken}`).toString("base64");
  authExpiry = Date.now() + 55 * 60 * 1000; // refresh every 55 min
  return authToken;
}

// --- Events cache ---
let eventsCache: any[] = [];
let eventsCacheTime = 0;
const CACHE_TTL = 15 * 60 * 1000; // 15 minutes

async function fetchEvents(): Promise<any[]> {
  if (Date.now() - eventsCacheTime < CACHE_TTL) return eventsCache;

  const auth = await getAuth();
  const tz = SKYLIGHT_TZ;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: tz }); // YYYY-MM-DD
  const tomorrow = new Date(Date.now() + 86400000).toLocaleDateString("en-CA", { timeZone: tz });

  const res = await fetch(
    `https://app.ourskylight.com/api/frames/${SKYLIGHT_FRAME_ID}/calendar_events?date_min=${today}&date_max=${tomorrow}&timezone=${tz}`,
    { headers: { Authorization: `Basic ${auth}` } }
  );

  const json = await res.json();
  eventsCache = (json.data ?? []).map((e: any) => {
    const a = e.attributes;
    return {
      summary: a.summary,
      all_day: a.all_day,
      starts_at: a.starts_at,
      ends_at: a.ends_at,
    };
  });
  eventsCacheTime = Date.now();
  return eventsCache;
}

// Warm the cache on startup
fetchEvents().catch(console.error);

Bun.serve({
  port: 8080,
  async fetch(req) {
    const url = new URL(req.url);

    // Proxy /lilbudmaker/* to the lilbudmaker server on port 3400
    if (url.pathname.startsWith("/lilbudmaker")) {
      const upstream = new URL(req.url);
      const lilbudmakerHost = process.env.LILBUDMAKER_HOST ?? "host.docker.internal";
      upstream.hostname = lilbudmakerHost;
      upstream.port = "3400";
      upstream.protocol = "http:";
      return fetch(new Request(upstream.toString(), req));
    }

    if (url.pathname === "/api/events") {
      try {
        const events = await fetchEvents();
        return Response.json({ events, date: new Date().toLocaleDateString("en-US", {
          weekday: "long", month: "long", day: "numeric", timeZone: SKYLIGHT_TZ,
        })});
      } catch (e: any) {
        return Response.json({ error: e.message }, { status: 500 });
      }
    }

    return new Response(html, {
      headers: { "Content-Type": "text/html" },
    });
  },
});

console.log("Listening on http://localhost:8080");
