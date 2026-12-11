import { expect, test } from "bun:test";
import { matchWhatsAppCommand, parseLaporCommand, parseLaporDetails, parsePeringatanCommand, relativeObservationOffsetMs } from "./whatsapp-commands";

test("normalizes a spoken command before classifying it and preserves clause boundaries", () => {
	expect(matchWhatsAppCommand(" Ｈａｌｏ,   ＬＡＰＯＲ？ Tidak ada ombak besar.\r\nPetir di Lampuuk sekarang.", true)).toEqual({
		command: "lapor", body: "tidak ada ombak besar.\npetir di lampuuk sekarang.",
		normalizedText: "halo, lapor? tidak ada ombak besar.\npetir di lampuuk sekarang.",
	});
	expect(matchWhatsAppCommand("Peringatan Lampuuk", true)?.command).toBe("peringatan");
	expect(matchWhatsAppCommand("Peringatan Lampuuk", false)?.command).toBe("peringatan");
});

test("near commands can clarify grounded input without reading ordinary speech as a report", () => {
	expect(matchWhatsAppCommand("Ngapor? Ombak besar di Pantai Lampuk sekarang.", true)?.command).toBe("clarify");
	expect(matchWhatsAppCommand("Lpaor, petir di Pantai Lampuk.", true)?.command).toBe("clarify");
	expect(matchWhatsAppCommand("!lpaor", false)?.command).toBe("clarify");
	expect(matchWhatsAppCommand("Saya lapar di Pantai Lampuuk sekarang", true)).toBeNull();
	expect(matchWhatsAppCommand("Lapar, ombak besar di Pantai Lampuuk", true)?.command).toBe("clarify");
	expect(matchWhatsAppCommand("Ngapor? Tidak ada ombak besar di Pantai Lampuuk", true)).toBeNull();
	expect(matchWhatsAppCommand("Apakah kamu sudah lapor?", true)).toBeNull();
});

test.each([
	"Lapor ombak besar di Pantai Depok",
	"Melaporkan ombak besar di Pantai Depok",
	"Aku melaporkan ombak besar di Pantai Depok",
	"Aku ingin melaporkan ombak besar di Pantai Depok",
	"Aku melihat ombak besar di Pantai Depok",
	"Terlihat ombak besar di Pantai Depok",
	"Di Pantai Depok, tampak ombak besar",
	"Barusan saya lihat ombak besar di Pantai Depok",
	"1 jam yang lalu aku lihat ombak besar di Pantai Depok",
	"Ada ombak besar di Pantai Depok",
	"Ombak besar di Pantai Depok",
])("recognizes a report without a command prefix in text and voice: %s", (text) => {
	for (const voice of [false, true]) {
		const match = matchWhatsAppCommand(text, voice);
		expect(match?.command).toBe("lapor");
		expect(parseLaporCommand(match!.body)).toEqual({
			ok: true, beachLocation: "pantai_depok", likCodes: ["Wn-4"],
		});
	}
});

test.each([
	"Aku melihat temanku di Pantai Depok",
	"Aku melihat video ombak besar di Pantai Depok",
	"Apakah terlihat ombak besar di Pantai Depok?",
	"Ada ombak besar di Pantai Depok?",
	"Katanya ada ombak besar di Pantai Depok",
	"Kalau ada ombak besar di Pantai Depok, jangan berenang",
	"Ombak besar akan datang di Pantai Depok",
	"Ombak besar diprediksi datang besok di Pantai Depok",
])("skips conversation without a direct observation: %s", (text) => {
	for (const voice of [false, true]) expect(matchWhatsAppCommand(text, voice)).toBeNull();
});

test("clarifies a near command when Whisper also changes the wave phrase and joins the location words", () => {
	const transcript = "Lahor, omok besar dipantai sama sekarang.";
	const result = matchWhatsAppCommand(transcript, true);
	expect(result?.command).toBe("clarify");
	expect(parseLaporCommand(result!.body)).toEqual({ ok: true, beachLocation: "pantai_samas", likCodes: ["Wn-4"] });
	expect(matchWhatsAppCommand("Lahor, tidak ada omok besar dipantai sama sekarang.", true)).toBeNull();
	expect(parseLaporCommand("!lapor omok dipantai sama sekarang.")).toMatchObject({ ok: false, missing: "signs" });
});

test.each([
	["ombak besar di Lampuuk", 0],
	["awan turun lalu bergumpal di Lampuuk", 0],
	["ombak besar di Lampuuk waktu sekarang.", 0],
	["sekarang ombak besar di Lampuuk.", 0],
	["ombak besar, di Lampuuk sekarang ya.", 0],
	["ombak besar di Lampuuk 1 jam yang lalu", 3_600_000],
	["satu jam yang lalu, ombak besar di Lampuuk", 3_600_000],
	["1 jam yang lalu aku lihat ombak besar di Lampuuk", 3_600_000],
	["samas Wn-4, sejam yang lalu", 3_600_000],
	["ombak besar di Lampuuk tadi sekitar 15 menit lalu", 900_000],
	["ombak besar di Lampuuk empat puluh lima menit yang lalu", 2_700_000],
	["ombak besar di Lampuuk dua belas menit yang lalu", 720_000],
	["ombak besar di Lampuuk setengah jam yang lalu", 1_800_000],
])("recognizes the observation time in %s", (report, offset) => {
	expect(relativeObservationOffsetMs(report)).toBe(offset);
});

test.each([
	"ombak besar di Lampuuk kemarin.",
	"ombak besar di Lampuuk 14:30.",
	"ombak besar tadi di Lampuuk sekarang.",
	"ombak besar dua menit sebelum sekarang.",
	"ombak besar di Lampuuk, bukan sekarang.",
	"ombak besar di Lampuuk, bukan 1 jam yang lalu.",
	"ombak besar di Lampuuk 1 jam 30 menit yang lalu.",
	"ombak besar di Lampuuk 1,5 jam yang lalu.",
	"ombak besar di Lampuuk seratus lima menit yang lalu.",
	"ombak besar di Lampuuk 1 jam lalu atau 20 menit lalu.",
	"ombak besar di Lampuuk 15 sampai 45 menit yang lalu.",
	"ombak besar di Lampuuk. Saya tiba di rumah sekarang.",
	"ombak besar di Lampuuk dan saya tiba di rumah 15 menit yang lalu.",
])("keeps observation time uncertain for %s", (report) => {
	expect(relativeObservationOffsetMs(report)).toBeUndefined();
});

test.each(Array.from({ length: 17 }, (_, i) => i + 1))(
	"WhatsApp accepts explicit Wn-%i without adding signs from prose", (number) => {
		expect(parseLaporCommand(`!lapor lampuuk WN-${number} awan gelap waktu=sekarang`)).toEqual({
			ok: true, beachLocation: "pantai_lampuuk", likCodes: [`Wn-${number}`],
		});
	},
);

test("mixed explicit codes deduplicate and preserve provisional observations", () => {
	expect(parseLaporCommand("!lapor samas WN-4 wn-16 WN-16")).toEqual({
		ok: true, beachLocation: "pantai_samas", likCodes: ["Wn-4", "Wn-16"],
	});
	expect(parseLaporCommand("!lapor samas WN-18")).toEqual({ ok: false, missing: "signs" });
});

test.each([
	["cerah tanpa awan saat angin barat", "Wn-10"],
	["suara gemuruh sekali", "Wn-11"],
	["bintang berkelap-kelip saat angin barat", "Wn-12"],
	["bintang dekat bulan", "Wn-14"],
	["kecoa beterbangan", "Wn-15"],
	["bulan di antara capit Bintang Kala", "Wn-16"],
	["paus muncul ke permukaan dan mengibaskan ekor", "Wn-17"],
])("recognizes Table B provisional observation: %s", (description, code) => {
	expect(parseLaporCommand(`!lapor lampuuk ${description}`)).toEqual({
		ok: true, beachLocation: "pantai_lampuuk", likCodes: [code],
	});
});

test("existing wave and wind commands still work", () => {
	expect(parseLaporCommand("!lapor lampuuk ombak besar peralihan angin")).toEqual({
		ok: true, beachLocation: "pantai_lampuuk", likCodes: ["Wn-4", "Wn-7"],
	});
});

test.each([
	["Bantai lampu", "pantai_lampuuk"],
	["Pantai lampuk", "pantai_lampuuk"],
	["Ule-le-ue", "pantai_ulee_lheue"],
	["Uleh, Leue", "pantai_ulee_lheue"],
	["Uleh. Leue", "pantai_ulee_lheue"],
	["ULHEE", "pantai_ulee_lheue"],
	["Ulee   Lheue", "pantai_ulee_lheue"],
	["Pantai Sama", "pantai_samas"],
	["Lok Ngah", "pantai_lhoknga"],
	["Lo ngak", "pantai_lhoknga"],
	["Rangah", "pantai_lhoknga"],
	["De-Pok", "pantai_depok"],
])("resolves beach spelling %s", (name, beachLocation) => {
	expect(parseLaporCommand(`!lapor ${name}, ombak besar`)).toEqual({
		ok: true, beachLocation, likCodes: ["Wn-4"],
	});
});

test.each(["Deopk", "Depokk", "Dpok", "Depuk"])("accepts a one-edit beach typo %s", (name) => {
	expect(parseLaporCommand(`Lapor ${name}, ombak besar`)).toEqual({
		ok: true, beachLocation: "pantai_depok", likCodes: ["Wn-4"],
	});
});

test.each([
	["awal turun", "Wn-1"],
	["awan bergumpal", "Wn-2"],
	["gumpalan awal tampak saling mendekat", "Wn-2"],
	["Kliat", "Wn-3"],
	["glombang tinggi", "Wn-4"],
	["belum bang besar", "Wn-4"],
	["lumba-lumba menggiring perahu", "Wn-5"],
	["camar terbang tergesa sambil bersuara keras", "Wn-6"],
	["amin barat ke timur", "Wn-7"],
	["amin barat beralih ke amin timur", "Wn-7"],
	["langitnya berawan", "Wn-8"],
	["langit tertutup awal tebal saat amin timur", "Wn-9"],
	["langit cerah tanpa awan saat amin barat", "Wn-10"],
	["terdengar gemuruh", "Wn-11"],
	["bintang berkedip saat angin barat", "Wn-12"],
	["bintangnya nggak kelihatan saat angin timur", "Wn-13"],
	["tidak terlihat bintang saat angin timur", "Wn-13"],
	["bintang sejajar dengan bulan", "Wn-14"],
	["lipas beterbangan", "Wn-15"],
	["bulan di antara dua capit kalajengking", "Wn-16"],
	["ikan paus muncul ke permukaan dan mengibaskan ekor", "Wn-17"],
])("matches the observation variant %s", (description, code) => {
	expect(parseLaporCommand(`${description} di pantai Lampuuk`)).toEqual({
		ok: true, beachLocation: "pantai_lampuuk", likCodes: [code],
	});
});

test("fuzzy matching accepts separate positive observations in free word order", () => {
	expect(parseLaporCommand("Ombaknya bsar sama anginnya barat ke timru di Deopk")).toEqual({
		ok: true, beachLocation: "pantai_depok", likCodes: ["Wn-4", "Wn-7"],
	});
	expect(parseLaporCommand("!lapor Depok awna turun dan suara gemurh")).toEqual({
		ok: true, beachLocation: "pantai_depok", likCodes: ["Wn-1", "Wn-11"],
	});
});

test.each([
	"!lapor sama nelayan ombak besar",
	"!lapor ombak besar sama hujan",
	"!lapor Depok dan Samas ombak besar",
	"!lapor Lampuuk dan di Deopk ombak besar",
	"!lapor Lampuukk dan Deopk ombak besar",
	"!lapor Depxx ombak besar",
])("leaves the location unresolved in %s", (report) => {
	expect(parseLaporCommand(report)).toEqual({ ok: false, missing: "location" });
});

test.each([
	"amin bilang awal minggu",
	"tidak ada ombak besar dan angin kencang",
	"tidak ada suara gemuruh keras",
	"bintang tidak dekat bulan; kecoa tidak terbang; paus tidak muncul ke permukaan",
])("does not infer an observation from %s", (description) => {
	expect(parseLaporCommand(`!lapor Lampuuk ${description}`)).toEqual({ ok: false, missing: "signs" });
});

test("negation stops before a contrasting positive observation", () => {
	expect(parseLaporCommand("!lapor Lampuuk tidak ada ombak besar tapi amin barat ke timur")).toEqual({
		ok: true, beachLocation: "pantai_lampuuk", likCodes: ["Wn-7"],
	});
});

test.each([
	["ada kilat, tapi tidak ada burung camar terbang cepat dan bersuara keras", ["Wn-3"]],
	["tidak ada burung camar terbang cepat dan bersuara keras, tapi ada kilat", ["Wn-3"]],
	["ada kilat, tapi saya tidak melihat ikan paus mengibaskan ekor", ["Wn-3"]],
	["ada kilat, tapi tidak ada gumpalan awan merendah", ["Wn-3"]],
	["ada kilat dan burung camar terbang cepat dan bersuara keras", ["Wn-3", "Wn-6"]],
	["ada kilat dan bintang tak terlihat saat angin timur", ["Wn-3", "Wn-13"]],
])("preserves the observed signs in text and voice: %s", (description, likCodes) => {
	for (const voice of [false, true]) {
		const match = matchWhatsAppCommand(`Lapor di Pantai Depok ${description}`, voice);
		expect(match?.command).toBe("lapor");
		expect(parseLaporCommand(match!.body)).toEqual({
			ok: true, beachLocation: "pantai_depok", likCodes,
		});
	}
});

test("alert lookup accepts the same normalized beach names", () => {
	expect(parsePeringatanCommand("!peringatan di Deopk")).toBe("pantai_depok");
	expect(parsePeringatanCommand("!peringatan Uleh, Leue")).toBe("pantai_ulee_lheue");
	expect(parsePeringatanCommand("!peringatan")).toBeNull();
});

test("an observation list captures both indicators but a compound observation remains one", () => {
	expect(parseLaporCommand("Aku mau lapor awan turun bergerombol dan ombak besar di Pantai Samas")).toEqual({
		ok: true, beachLocation: "pantai_samas", likCodes: ["Wn-1", "Wn-4"],
	});
	expect(parseLaporCommand("!lapor Samas awan turun dan membentuk gumpalan")).toEqual({
		ok: true, beachLocation: "pantai_samas", likCodes: ["Wn-1"],
	});
	expect(parseLaporCommand("!lapor Samas awan turun dan bergumpal")).toEqual({
		ok: true, beachLocation: "pantai_samas", likCodes: ["Wn-1"],
	});
	expect(parseLaporCommand("!lapor Samas awn glp dan bergumpal")).toEqual({
		ok: true, beachLocation: "pantai_samas", likCodes: ["Wn-2"],
	});
	expect(parseLaporCommand("!lapor Samas hujan deras dan angin timur")).toEqual({
		ok: true, beachLocation: "pantai_samas", likCodes: ["Wn-9"],
	});
	expect(parseLaporCommand("!lapor Samas paus muncul ke permukaan dan mengibaskan ekor dan petir")).toEqual({
		ok: true, beachLocation: "pantai_samas", likCodes: ["Wn-17", "Wn-3"],
	});
});

test.each(["awan gelap", "awn gelap", "awn glp"])("asks the same question about %s", (phrase) => {
	expect(parseLaporCommand(`!lapor Samas ${phrase}`)).toEqual({
		ok: false, missing: "signs", clarification: "Awannya turun, bergumpal atau menyatu, atau menutupi langit?",
	});
	expect(parseLaporCommand(`!lapor Samas ${phrase} menutupi langit`)).toEqual({
		ok: true, beachLocation: "pantai_samas", likCodes: ["Wn-8"],
	});
});

test.each(["hujan deras", "angin kencang", "air laut naik", "angin puting beliung", "cuaca buruk", "paus muncul ke permukaan"])(
	"requests clarification before recording %s even with another recognized sign", (phrase) => {
		expect(parseLaporCommand(`!lapor Samas ombak besar dan ${phrase}`)).toMatchObject({
			ok: false, missing: "signs", clarification: expect.any(String),
		});
	},
);

test.each(["langitnya aneh", "airnya terlihat aneh", "gelombang, awan, angin", "bunyi aneh", "bulan terlihat berbeda", "kecoanya aneh"])(
	"retains a clear sign while asking about %s",
	(description) => {
		expect(parseLaporDetails(`ombak besar dan ${description} di Pantai Depok`)).toMatchObject({
			beachLocation: "pantai_depok", likCodes: ["Wn-4"], clarifications: expect.arrayContaining([expect.any(String)]),
		});
	},
);
