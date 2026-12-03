import Stripe from "stripe";

export async function handleWebhook(request, env) {
	const stripe = new Stripe(env.STRIPE_API_KEY);
	const rawBody = await request.text();
	const sigHeader = request.headers.get("stripe-signature");

	console.log("llegó un webhook mi gente");
	const evento = await stripe.webhooks.constructEventAsync(
		rawBody,
		sigHeader,
		env.STRIPE_WEBHOOK_SECRET,
		undefined,
		Stripe.createSubtleCryptoProvider()
	);
	const tipo = evento.data.object.metadata.tipo;
	if (tipo !== "tienda"){
		console.log("no es de tienda");
		return Response.json({ received: true });
	}

	if (evento.type === "payment_intent.payment_failed" || evento.type === "payment_intent.canceled") {
		console.log("canceló el pago");
		console.log("sacamos stock de reserva");
		const reserved = JSON.parse(evento.data.object.metadata?.items || "[]");
		for (const r of reserved) {
			await env.DB
				.prepare("UPDATE stock SET existencias = existencias + ? WHERE id = ?")
				.bind(r.qty, r.id)
				.run();
		}
		return Response.json({ received: true });
	}

	if (evento.type !== "payment_intent.succeeded") {
		return Response.json({ received: true });
	}
	console.log("confirmó el pago");
	console.log("preparamos fila del csv para el correo automágico");
	const meta = evento.data.object.metadata || {};
	const reserved = JSON.parse(meta.items || "[]");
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
		JSON.stringify(reserved),
		amountEur,
		"",
		"",
		"",
		""
	].map(esc).join(";");

	await env.DB
		.prepare("INSERT OR IGNORE INTO pedidos_csv (id, csv_row, sent, created_at) VALUES (?, ?, 0, ?)")
		.bind(ref, csvRow, Date.now())
		.run();

	return Response.json({ received: true });
}
