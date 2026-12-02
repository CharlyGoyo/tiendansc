import Stripe from "stripe";

const SHIPPING_EUR = 5;
const CALENDAR_ID = 33;
const FREE_SHIPPING_QTY = 8;

export async function handleIntent({ request, env }) {
	const body = await request.json();

	const required = ["nombre", "apellidos", "direccion1", "postal", "poblacion", "provincia", "telefono", "correo"];
	if (required.some((k) => !String(body?.[k] ?? "").trim())) {
		return Response.json({ error: "Faltan datos obligatorios" }, { status: 400 });
	}

	if (!Array.isArray(body.items) || body.items.length === 0) {
		return Response.json({ error: "Carrito vacío" }, { status: 400 });
	}

	const items = [];
	for (const it of body.items) {
		const id = Number(it?.id);
		const qty = Number(it?.qty);
		if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(qty) || qty < 1 || qty > 10) {
			return Response.json({ error: "Datos de artículo no válidos" }, { status: 400 });
		}
		items.push({ id, qty });
	}

	const reserved = [];
	let itemsCents = 0;

	try {
		for (const item of items) {
			const row = await env.DB
				.prepare("UPDATE stock SET existencias = existencias - ? WHERE id = ? AND existencias >= ? RETURNING precio")
				.bind(item.qty, item.id, item.qty)
				.first();

			if (!row) {
				throw new Error("OUT_OF_STOCK");
			}

			itemsCents += Math.round(Number(row.precio) * 100) * item.qty;
			reserved.push(item);
		}

		const calendarQty = reserved
			.filter((r) => r.id === CALENDAR_ID)
			.reduce((acc, r) => acc + r.qty, 0);
		const amountCents = itemsCents + (calendarQty >= FREE_SHIPPING_QTY ? 0 : SHIPPING_EUR) * 100;

		const stripe = new Stripe(env.STRIPE_API_KEY);
		const intent = await stripe.paymentIntents.create({
			amount: amountCents,
			currency: "eur",
			automatic_payment_methods: { enabled: true },
			receipt_email: body.correo.trim(),
			metadata: {
				tipo: "tienda",
				items: JSON.stringify(reserved),
				nombre: body.nombre.trim(),
				apellidos: body.apellidos.trim(),
				direccion1: body.direccion1.trim(),
				direccion2: String(body.direccion2 ?? "").trim(),
				postal: body.postal.trim(),
				poblacion: body.poblacion.trim(),
				provincia: body.provincia.trim(),
				region: String(body.region ?? "ES").trim(),
				telefono: body.telefono.trim(),
				notas: String(body.notas ?? "").trim()
			}
		});

		return Response.json({
			clientSecret: intent.client_secret,
			amount: amountCents
		});
	} catch (err) {
		if (reserved.length > 0) {
			await env.DB.batch(
				reserved.map((r) =>
					env.DB.prepare("UPDATE stock SET existencias = existencias + ? WHERE id = ?").bind(r.qty, r.id)
				)
			);
		}

		if (err.message === "OUT_OF_STOCK") {
			return Response.json({ error: "Sin stock suficiente" }, { status: 409 });
		}
		return Response.json({ error: "Error creando el intento de pago" }, { status: 500 });
	}
}
