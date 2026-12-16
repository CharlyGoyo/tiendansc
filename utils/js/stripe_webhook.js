/* STRIPE-WEBHOOK.JS CON INTEGRACIÓN DE PACKLINK - as of 15-12-2026 */
import Stripe from "stripe";

export async function handleWebhook(request, env) {
	const stripe = new Stripe(env.STRIPE_API_KEY);
	const rawBody = await request.text();
	const sigHeader = request.headers.get("stripe-signature");

	const evento = await stripe.webhooks.constructEventAsync(
		rawBody,
		sigHeader,
		env.STRIPE_WEBHOOK_SECRET,
		undefined,
		Stripe.createSubtleCryptoProvider()
	);
	console.log(`llegó un webhook: ${evento.type}`);

	const pi = evento.data.object;
	const meta = pi.metadata || {};
	if (meta.tipo !== "tienda") {
		console.log("no es de tienda");
		return Response.json({ received: true });
	}

	if (evento.type === "payment_intent.canceled") {
		console.log(`${meta.nombre} ha cancelado un pago de ${pi.amount} céntimos`);
		const items = (meta.items || "").split(",").map((pair) => {
			const [id, qty] = pair.split(":").map(Number);
			return { id, qty };
		});

		const results = await env.DB.batch([
			...items.map((r) =>
				env.DB.prepare(
					"UPDATE stock SET existencias = existencias + ? WHERE id = ? AND EXISTS (SELECT 1 FROM reserved WHERE pi_id = ? AND status = 'reserved')"
				).bind(r.qty, r.id, pi.id)
			),
			env.DB.prepare("UPDATE reserved SET status = 'canceled' WHERE pi_id = ? AND status = 'reserved'").bind(pi.id)
		]);
		console.log(results.at(-1).meta.changes === 0 ? "lo tengo repe" : "devolvemos el stock");

		return Response.json({ received: true });
	}

	if (evento.type === "charge.refunded" && pi.refunded && pi.payment_intent) {
		console.log(`${meta.nombre} ha reembolsado ${pi.amount_refunded} céntimos`);
		const items = (meta.items || "").split(",").map((pair) => {
			const [id, qty] = pair.split(":").map(Number);
			return { id, qty };
		});

		const results = await env.DB.batch([
			...items.map((r) =>
				env.DB.prepare("UPDATE stock SET existencias = existencias + ? WHERE id = ? AND EXISTS (SELECT 1 FROM reserved WHERE pi_id = ? AND status = 'confirmed')").bind(r.qty, r.id, pi.payment_intent)
			),
			env.DB.prepare("UPDATE pedidos_csv SET sent = 1 WHERE id = ?").bind(pi.payment_intent),
			env.DB.prepare("UPDATE reserved SET status = 'refunded' WHERE pi_id = ? AND status = 'confirmed'").bind(pi.payment_intent)
		]);
		console.log(results.at(-1).meta.changes === 0 ? "reembolso repe" : "devolvemos stock");

		return Response.json({ received: true });
	}

	if (evento.type !== "payment_intent.succeeded") {
		console.log("este tipo de webhook no nos interesa");
		return Response.json({ received: true });
	}

	const reserved = (meta.items || "").split(",").map((pair) => {
		const [id, qty] = pair.split(":").map(Number);
		return { id, qty };
	});

	const { results: stockRows } = await env.DB
		.prepare(`SELECT id, nombre FROM stock WHERE id IN (${reserved.map(() => "?").join(",")})`)
		.bind(...reserved.map((r) => r.id))
		.all();

	const namesById = Object.fromEntries(stockRows.map((s) => [s.id, s.nombre]));
	const articuloTxt = reserved.map((r) => `${r.qty}x ${namesById[r.id] || `#${r.id}`}`).join(", ");
	const amountEur = ((pi.amount ?? 0) / 100).toFixed(2);

	console.log("preparamos la fila csv");
	const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
	const csvRow = [
		pi.id,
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
		pi.receipt_email || meta.email || "",
		"",
		articuloTxt,
		amountEur,
		"",
		"",
		"",
		""
	].map(esc).join(";");

	console.log("metemos fila csv en DB y confirmamos pago");
	await env.DB.batch([
		env.DB.prepare("UPDATE reserved SET status = 'confirmed' WHERE pi_id = ?").bind(pi.id),
		env.DB.prepare("INSERT OR IGNORE INTO pedidos_csv (id, csv_row, sent, created_at) VALUES (?, ?, 0, ?)").bind(pi.id, csvRow, Date.now())
	]);

	return Response.json({ received: true });
}
