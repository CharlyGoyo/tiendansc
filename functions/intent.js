import Stripe from "stripe";

const MAX_QTY = 30;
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

	console.log(env.TURNSTILE_SECRET);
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
	let totalQty = 0;
	for (const it of body.items) {
		const id = Number(it?.id);
		const qty = Number(it?.qty);
		totalQty += qty;
		if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(qty) || qty < 1 || totalQty > MAX_QTY) {
			console.log("intentó elegir un número raro de productos - sad");
			return Response.json({ error: "Datos de artículo no válidos" }, { status: 400 });
		}
		items.push({ id, qty });
	}

	/* 1. Leer precios de D1 */
	const { results: dbItems } = await env.DB
		.prepare(`SELECT id, precio FROM stock WHERE id IN (${items.map(() => "?").join(",")})`)
		.bind(...items.map((i) => i.id))
		.all();

	const priceMap = Object.fromEntries(dbItems.map((r) => [r.id, Math.round(Number(r.precio) * 100)]));
	const itemsCents = items.reduce((sum, i) => sum + priceMap[i.id] * i.qty, 0);
	const calendarQty = items.find((i) => i.id === CALENDAR_ID)?.qty || 0;
	const amountCents = itemsCents + (calendarQty >= FREE_SHIPPING_QTY ? 0 : SHIPPING_EUR) * 100;
	const itemsStr = items.map((i) => `${i.id}:${i.qty}`).join(",");

	/* 2. Crear PaymentIntent en Stripe */
	console.log("creamos el payment intent");
	const stripe = new Stripe(env.STRIPE_API_KEY);
	let intent;
	try {
		intent = await stripe.paymentIntents.create({
			amount: amountCents,
			currency: "eur",
			automatic_payment_methods: { enabled: true },
			receipt_email: body.correo.trim(),
			metadata: {
				tipo: "tienda",
				items: itemsStr,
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
	} catch {
		console.log("error al crear el paymentintent");
		return Response.json({ error: "Error creando el intento de pago" }, { status: 500 });
	}

	/* 3. Reservar stock + insertar en reserved en un único batch atómico */
	console.log("vamos a reservar el stock");
	try {
		await env.DB.batch([
			...items.map((item) =>
				env.DB.prepare("UPDATE stock SET existencias = existencias - ? WHERE id = ?").bind(item.qty, item.id)
			),
			env.DB.prepare("INSERT INTO reserved (pi_id, items, status, created_at) VALUES (?, ?, 'reserved', ?)")
			.bind(intent.id, itemsStr, Date.now())
		]);

		console.log("stock reservado. Devolvemos el client secret");
		return Response.json({
			clientSecret: intent.client_secret,
			amount: amountCents
		});
	} catch {
		console.log("error. No hay stock. Cancelamos el payment intent");
		await stripe.paymentIntents.cancel(intent.id).catch(() => {});
		return Response.json({ error: "Sin stock suficiente" }, { status: 409 });
	}
}
