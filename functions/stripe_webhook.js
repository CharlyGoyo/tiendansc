import Stripe from "stripe";

export async function handleWebhook(request, env) {
	const stripe = new Stripe(env.STRIPE_API_KEY);
	const rawBody = await request.text();
	const sigHeader = request.headers.get("stripe-signature");

	console.log("llegó un webhook mi gente");
	console.log("sig:", sigHeader?.slice(0, 25), "secret:", env.STRIPE_WEBHOOK_SECRET?.slice(0, 10), "len:", env.STRIPE_WEBHOOK_SECRET?.length);
	const evento = await stripe.webhooks.constructEventAsync(
		rawBody,
		sigHeader,
		env.STRIPE_WEBHOOK_SECRET,
		undefined,
		Stripe.createSubtleCryptoProvider()
	);

	const meta = evento.data.object.metadata || {};
	if (meta.tipo !== "tienda"){
		console.log("no es de tienda");
		return Response.json({ received: true });
	}
	console.log("es de tienda");

	const reserved = (meta.items || "")
		.split(",")
		.filter(Boolean)
		.map((pair) => {
			const [id, qty] = pair.split(":").map(Number);
			return { id, qty };
		});

	if (evento.type === "payment_intent.canceled") {
		console.log(`${meta.nombre} ha cancelado el pago de ${evento.data.object.amount} céntimos`);
		const { meta: dbMeta } = await env.DB
			.prepare("INSERT OR IGNORE INTO webhook_cancelados (id, created_at) VALUES (?, ?)")
			.bind(evento.data.object.id, Date.now())
			.run();

		if (dbMeta.changes === 0) {
			console.log("lo tengo repe");
			return Response.json({ received: true });
		} 

		console.log("sacamos stock de reserva");
		for (const r of reserved) {
			await env.DB
				.prepare("UPDATE stock SET existencias = existencias + ? WHERE id = ?")
				.bind(r.qty, r.id)
				.run();
		}
		return Response.json({ received: true });
	}

	if (evento.type !== "payment_intent.succeeded") {
		console.log("no nos interesa este webhook");
		return Response.json({ received: true });
	}
	console.log("confirmó el pago");
	console.log("preparamos fila del csv para el correo automágico");
	const { results: stockRows } = await env.DB
		.prepare(`SELECT id, nombre FROM stock WHERE id IN (${reserved.map(() => "?").join(",")})`)
		.bind(...reserved.map((r) => r.id))
		.all();

	const namesById = Object.fromEntries(stockRows.map((s) => [s.id, s.nombre]));
	const articuloTxt = reserved.map((r) => `${r.qty}x ${namesById[r.id] || `#${r.id}`}`).join(", ");
	const amountEur = ((evento.data.object.amount ?? 0) / 100).toFixed(2);
	const ref = evento.data.object.id;

	const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
	const csvRow = [
		ref,
		env.PACKLINK_SENDER_NAME || "",
		env.PACKLINK_SENDER_SURNAME || "",
		env.PACKLINK_SENDER_COMPANY || "",
		env.PACKLINK_SENDER_STREET1 || "",
		env.PACKLINK_SENDER_STREET2 || "",
		env.PACKLINK_SENDER_POSTAL || "",
		env.PACKLINK_SENDER_CITY || "",
		env.PACKLINK_SENDER_PROVINCE || "",
		env.PACKLINK_SENDER_COUNTRY || "ES",
		env.PACKLINK_SENDER_PHONE || "",
		env.PACKLINK_SENDER_EMAIL || "",
		meta.nombre || "",
		meta.apellidos || "",
		meta.empresa || "",
		meta.direccion1 || "",
		meta.direccion2 || "",
		meta.postal || "",
		meta.poblacion || "",
		meta.provincia || "",
		meta.region || "ES",
		meta.telefono || "",
		evento.data.object.receipt_email || meta.email || "",
		"",
		articuloTxt,
		amountEur,
		"",
		"",
		"",
		""
	].map(esc).join(";");

	const { meta: dbMeta } = await env.DB
		.prepare("INSERT OR IGNORE INTO pedidos_csv (id, csv_row, sent, created_at) VALUES (?, ?, 0, ?)")
		.bind(ref, csvRow, Date.now())
		.run();
	if (dbMeta.changes === 0){
		console.log("lo tengo repe");
	}

	return Response.json({ received: true });
}
