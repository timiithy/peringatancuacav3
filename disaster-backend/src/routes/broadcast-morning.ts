import { Hono } from "hono";
import { sendOpenClawAlert } from "../lib/openclaw";
import { listActiveWhatsAppWarnings, noActiveWarning } from "../lib/whatsapp-status";

const route = new Hono();

const BEACH_COORDS = [
	{ slug: "pantai_lampuuk", name: "Pantai Lampuuk", lat: 5.4487, lon: 95.2144 },
	{ slug: "pantai_lhoknga", name: "Pantai Lhoknga", lat: 5.4733, lon: 95.2167 },
	{ slug: "pantai_ulee_lheue", name: "Pantai Ulee Lheue", lat: 5.5547, lon: 95.3172 },
	{ slug: "pantai_depok", name: "Pantai Depok", lat: -7.8856, lon: 110.3319 },
	{ slug: "pantai_samas", name: "Pantai Samas", lat: -8.0283, lon: 110.3275 },
];

const WMO_WEATHER: Record<number, string> = {
	0: "Cerah", 1: "Cerah", 2: "Cerah berawan", 3: "Mendung",
	45: "Berkabut", 48: "Berkabut",
	51: "Gerimis", 53: "Gerimis", 55: "Gerimis",
	61: "Hujan", 63: "Hujan", 65: "Hujan",
	71: "Salju", 73: "Salju", 75: "Salju",
	80: "Hujan ringan", 81: "Hujan ringan", 82: "Hujan ringan",
	95: "Badai petir", 96: "Badai petir", 99: "Badai petir",
};

const MOON_PHASE: Record<string, string> = {
	"New Moon": "Bulan Baru",
	"Waxing Crescent": "Bulan Sabit Meningkat",
	"First Quarter": "Bulan Separuh",
	"Waxing Gibbous": "Bulan Cembung Meningkat",
	"Full Moon": "Bulan Purnama",
	"Waning Gibbous": "Bulan Cembung Menurun",
	"Last Quarter": "Bulan Separuh Akhir",
	"Waning Crescent": "Bulan Sabit Menurun",
};

async function fetchWeather(): Promise<{ condition: string; windSpeed: number; waveHeight: number }[] | null> {
	try {
		const lats = BEACH_COORDS.map((b) => b.lat).join(",");
		const lons = BEACH_COORDS.map((b) => b.lon).join(",");

		const [forecastRes, marineRes] = await Promise.all([
			fetch(
				`https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
				`&current=weather_code,wind_speed_10m&timezone=Asia/Jakarta&forecast_days=1`,
			),
			fetch(
				`https://api.open-meteo.com/v1/marine?latitude=${lats}&longitude=${lons}` +
				`&current=wave_height&timezone=Asia/Jakarta&forecast_days=1`,
			),
		]);

		if (!forecastRes.ok || !marineRes.ok) return null;

		const forecast = (await forecastRes.json()) as Record<string, unknown>;
		const marine = (await marineRes.json()) as Record<string, unknown>;

		const current = forecast.current as Record<string, unknown> | undefined;
		const marineCurrent = marine.current as Record<string, unknown> | undefined;

		if (!current || !marineCurrent) return null;

		const weatherCodes = current.weather_code as number[] | number;
		const windSpeeds = current.wind_speed_10m as number[] | number;
		const waveHeights = marineCurrent.wave_height as number[] | number;

		return BEACH_COORDS.map((_, i) => ({
			condition: WMO_WEATHER[(Array.isArray(weatherCodes) ? weatherCodes[i] : weatherCodes) as number] ?? "Tidak diketahui",
			windSpeed: Math.round(Array.isArray(windSpeeds) ? windSpeeds[i] : windSpeeds),
			waveHeight: Math.round((Array.isArray(waveHeights) ? waveHeights[i] : waveHeights) * 10) / 10,
		}));
	} catch (err) {
		console.error("[broadcast-morning] Failed to fetch weather:", err);
		return null;
	}
}

async function fetchAstronomy(): Promise<{
	sunrise: string;
	sunset: string;
	moonPhase: string;
} | null> {
	try {
		const lats = BEACH_COORDS.map((b) => b.lat).join(",");
		const lons = BEACH_COORDS.map((b) => b.lon).join(",");

		const res = await fetch(
			`https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
			`&daily=sunrise,sunset&timezone=Asia/Jakarta&forecast_days=1`,
		);

		if (!res.ok) return null;

		const data = (await res.json()) as Record<string, unknown>;
		const daily = data.daily as Record<string, unknown> | undefined;
		if (!daily) return null;

		const sunrise = daily.sunrise as string[] | undefined;
		const sunset = daily.sunset as string[] | undefined;

		if (!sunrise?.[0] || !sunset?.[0]) return null;

		const sunriseTime = new Date(sunrise[0]).toLocaleTimeString("id-ID", {
			hour: "2-digit",
			minute: "2-digit",
		});
		const sunsetTime = new Date(sunset[0]).toLocaleTimeString("id-ID", {
			hour: "2-digit",
			minute: "2-digit",
		});

		const today = new Date().toISOString().split("T")[0];

		const moonRes = await fetch(
			`https://api.weatherapi.com/v1/astronomy.json?key=${process.env.WEATHERAPI_KEY ?? ""}&q=-6.2,106.8&dt=${today}`,
		);

		let moonPhase = "";
		if (moonRes.ok) {
			const moonData = (await moonRes.json()) as Record<string, unknown>;
			const astro = moonData.astronomy as Record<string, unknown> | undefined;
			const astroObj = astro?.astro as Record<string, unknown> | undefined;
			const rawPhase = astroObj?.moon_phase as string | undefined;
			moonPhase = (rawPhase && MOON_PHASE[rawPhase]) ? MOON_PHASE[rawPhase] : (rawPhase ?? "Tidak diketahui");
		} else {
			moonPhase = "Tidak diketahui";
		}

		return { sunrise: sunriseTime, sunset: sunsetTime, moonPhase };
	} catch (err) {
		console.error("[broadcast-morning] Failed to fetch astronomy:", err);
		return null;
	}
}

route.get("/broadcast/morning", async (c) => {
	console.log("[broadcast-morning] Starting morning broadcast...");

	const [alerts, weather, astronomy] = await Promise.all([
		listActiveWhatsAppWarnings().catch(() => null),
		fetchWeather(),
		fetchAstronomy(),
	]);

	const sections: string[] = [];

	sections.push("\u{1F305} SELAMAT PAGI \u2014 Laporan Cuaca Laut");
	sections.push("");

	if (alerts === null) {
		sections.push("Info peringatan aktif belum dapat diambil.");
	} else {
		sections.push(alerts.join("\n\n") || noActiveWarning());
	}

	if (weather) {
		sections.push("");
		sections.push("\u{1F324}\uFE0F CUACA HARI INI");
		BEACH_COORDS.forEach((beach, i) => {
			const w = weather[i];
			if (w) {
				const shortName = beach.name.replace("Pantai ", "");
				sections.push(`\u{1F4CD} ${shortName}: ${w.condition}, angin ${w.windSpeed} km/h, ombak ${w.waveHeight}m`);
			}
		});
	} else {
		sections.push("");
		sections.push("\u{1F324}\uFE0F CUACA HARI INI");
		sections.push("Data cuaca belum tersedia.");
	}

	if (astronomy) {
		sections.push("");
		sections.push("\u{1F319} INFO LAUT");
		sections.push(`Sunrise: ${astronomy.sunrise} WIB | Sunset: ${astronomy.sunset} WIB`);
		sections.push(`Fase bulan: ${astronomy.moonPhase}`);
	}

	const message = sections.join("\n");

	console.log("[broadcast-morning] Sending broadcast, length:", message.length);

	try {
		await sendOpenClawAlert(message);
		return c.json({
			ok: true,
			sent: true,
			alertsCount: alerts?.length ?? null,
			weatherAvailable: weather !== null,
			astronomyAvailable: astronomy !== null,
		});
	} catch (err) {
		console.error("[broadcast-morning] Failed to send:", err);
		return c.json({ ok: true, sent: false, error: "Failed to send broadcast" }, 500);
	}
});

export default route;
