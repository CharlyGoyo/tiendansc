import Stripe from "stripe";
import { AwsClient } from "aws4fetch";

export async function handleStripeWebhook(request, env) {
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

	const items = (meta.items || "").split(",").map((pair) => {
		const [id, qty] = pair.split(":").map(Number);
		return { id, qty };
	});

	if (evento.type === "payment_intent.canceled") {
		console.log(`${meta.nombre} ha cancelado un pago de ${pi.amount} céntimos`);

		const results = await env.DB.batch([
			...items.map((r) =>
				env.DB.prepare(
					"UPDATE stock SET existencias = existencias + ? WHERE id = ? AND EXISTS (SELECT 1 FROM reserved WHERE pi_id = ? AND status = 'reserved')"
				).bind(r.qty, r.id, pi.id)
			),
			env.DB.prepare("UPDATE reserved SET status = 'canceled' WHERE pi_id = ? AND status = 'reserved'").bind(pi.id)
		]);

		if (results.at(-1).meta.changes === 0){
			console.log("lo tengo repe");
		}
		else{
			console.log("devolvemos el stock");
		}

		return Response.json({ received: true });
	}

	if (evento.type === "charge.refunded" && pi.refunded && pi.payment_intent) {
		console.log(`${meta.nombre} ha reembolsado ${pi.amount_refunded} céntimos`);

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
		pi.receipt_email || meta.correo || "",
		"",
		articuloTxt,
		amountEur,
		"",
		"",
		"",
		""
	].map(esc).join(";");

	const confirmBatch = await env.DB.batch([
		env.DB.prepare("UPDATE reserved SET status = 'confirmed' WHERE pi_id = ?").bind(pi.id),
		env.DB.prepare("INSERT OR IGNORE INTO pedidos_csv (id, csv_row, sent, created_at) VALUES (?, ?, 0, ?)").bind(pi.id, csvRow, Date.now())
	]);

	if (confirmBatch.at(-1).meta.changes > 0) {
		console.log("metemos fila csv en DB y confirmamos pago");
		console.log(`vamos a mandar un correo automágico a ${meta.nombre} - ${pi.receipt_email}`);
		const aws = new AwsClient({
			accessKeyId: env.AWS_ACCESS_KEY_ID,
			secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
			region: env.AWS_REGION,
			service: "ses",
		});

		const itemsStr = reserved.map((r) => `${namesById[r.id]} - x${r.qty}`).join("\n");
		const res = await aws.fetch(`https://email.${aws.region}.amazonaws.com/v2/email/outbound-emails`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				FromEmailAddress: env.TIENDA_SENDER_MAIL,
				Destination: { ToAddresses: [pi.receipt_email] },
				Content: {
					Simple: {
						Subject: { Data: "Su pedido en la tienda de NSC-E" },
						Body: {
							Text: {
								Data: `Estimado/a ${meta.nombre}:\n\nMuchas gracias por su compra en la tienda de Nuestra Señora de la Cristiandad - España.\n\nSu pedido ha sido el siguiente:\n\n${itemsStr}\n\nSi hay algún inconveniente, no dude en ponerse en contacto con nosotros respondiendo a este correo electrónico.\n\nUn saludo en Cristo.\nLa organización de NSC-E.`
							}
						}
					}
				},
			}),
		});
		if (!res.ok) {
			console.log(`HAS PELAO: ${res.headers.get("x-amzn-errortype")}`);
		}
	}
	else {
		console.log("lo tengo repe");
	}

	console.log("todo ok");
	return Response.json({ received: true });
}
