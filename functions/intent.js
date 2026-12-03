import Stripe from "stripe";

const MAX_QTY = 100;
const SHIPPING_EUR = 5;
const CALENDAR_ID = 33;
const FREE_SHIPPING_QTY = 8;

export async function handleIntent(request, env) {
	/* verificaciones de seguridad: */
	const raw = await request.text();
	if (raw.length > 8192){
		console.log("han mandado una request a /intent de +8kB de body");
		return new Response("Payload too large", { status: 413 });
	}
	const body = JSON.parse(raw);

	const verifyRes = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			secret: env.TURNSTILE_SECRET,
			response: body["cf-turnstile-response"],
			remoteip: request.headers.get("CF-Connecting-IP")
		})
	});

	const verifyData = await verifyRes.json();
	if (!verifyData.success) {
		console.log("ups, tenemos un bot mi gente");
		return Response.json({ error: "Fallo en la verificación antibot" }, { status: 403 });
	}
	
	/* ahora sí, validar el form: */
	const required = ["nombre", "apellidos", "direccion1", "postal", "poblacion", "provincia", "telefono", "correo"];
	console.log("alguién compró mi gente");
	if (required.some((k) => !String(body?.[k] || "").trim())) {
		console.log("puso mal los datos - sad");
		return Response.json({ error: "Faltan datos obligatorios" }, { status: 400 });
	}

	if (!Array.isArray(body.items) || body.items.length === 0) {
		console.log("puso mal el carrito - sad");
		return Response.json({ error: "Carrito vacío" }, { status: 400 });
	}

	const items = [];
	for (const it of body.items) {
		const id = Number(it?.id);
		const qty = Number(it?.qty);
		if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
			console.log("intentó elegir un número raro de productos - sad");
			return Response.json({ error: "Datos de artículo no válidos" }, { status: 400 });
		}
		items.push({ id, qty });
	}

	const reserved = [];
	let itemsCents = 0;

	try {
		console.log("vamos a reservar los artículos");
		for (const item of items) {
			const row = await env.DB
				.prepare("UPDATE stock SET existencias = existencias - ? WHERE id = ? AND existencias >= ? RETURNING precio")
				.bind(item.qty, item.id, item.qty)
				.first();

			/* I should really use strong typing */
			if (!row) {
				throw new Error("OUT_OF_STOCK");
			}

			/* cambia esto */
			itemsCents += Math.round(Number(row.precio) * 100) * item.qty;
			reserved.push(item);
		}

		const calendarQty = reserved.find((r) => r.id === CALENDAR_ID)?.qty || 0;
		const amountCents = itemsCents + (calendarQty >= FREE_SHIPPING_QTY ? 0 : SHIPPING_EUR) * 100;

		console.log("creamos el paymentintent");
		const stripe = new Stripe(env.STRIPE_API_KEY);
		const intent = await stripe.paymentIntents.create({
			amount: amountCents,
			currency: "eur",
			automatic_payment_methods: { enabled: true },
			receipt_email: body.correo.trim(),
			metadata: {
				tipo: "tienda",
				items: reserved.map((r) => `${r.id}:${r.qty}`).join(","),
				nombre: body.nombre.trim(),
				apellidos: body.apellidos.trim(),
				direccion1: body.direccion1.trim(),
				direccion2: String(body.direccion2 || "").trim(),
				postal: body.postal.trim(),
				poblacion: body.poblacion.trim(),
				provincia: body.provincia.trim(),
				region: String(body.region || "ES").trim(),
				telefono: body.telefono.trim(),
				notas: String(body.notas || "").trim()
			}
		});

		console.log("devolvemos el client secret");
		return Response.json({
			clientSecret: intent.client_secret,
			amount: amountCents
		});
	} catch (err) {
		console.log("abortar misión, ha habido error. Devolvemos la base de datos a su estado anterior");
		if (reserved.length > 0) {
			await env.DB.batch(
				reserved.map((r) =>
					env.DB.prepare("UPDATE stock SET existencias = existencias + ? WHERE id = ?").bind(r.qty, r.id)
				)
			);
		}

		if (err.message === "OUT_OF_STOCK") {
			console.log("el stock ha cambiado mi gente");
			return Response.json({ error: "Sin stock suficiente" }, { status: 409 });
		}
		console.log("HEMOS PELAO por algo del stripe");
		return Response.json({ error: "Error creando el intento de pago" }, { status: 500 });
	}
}
