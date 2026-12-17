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

		console.log(results.at(-1).meta.changes === 0 ? "lo tengo repe" : "devolvemos el stock");
		return Response.json({ received: true });
	}

	if (evento.type === "charge.refunded" && pi.refunded && pi.payment_intent) {
		console.log(`${meta.nombre} ha reembolsado ${pi.amount_refunded} céntimos`);

		const results = await env.DB.batch([
			...items.map((r) =>
				env.DB.prepare(
					"UPDATE stock SET existencias = existencias + ? WHERE id = ? AND EXISTS (SELECT 1 FROM reserved WHERE pi_id = ? AND status = 'confirmed')"
				).bind(r.qty, r.id, pi.payment_intent)
			),
			env.DB.prepare("UPDATE reserved SET status = 'refunded' WHERE pi_id = ? AND status = 'confirmed'").bind(pi.payment_intent)
		]);

		console.log(results.at(-1).meta.changes === 0 ? "reembolso repe" : "devolvemos stock");
		return Response.json({ received: true });
	}

	if (evento.type !== "payment_intent.succeeded") {
		console.log("este tipo de webhook no nos interesa");
		return Response.json({ received: true });
	}

	const confirm = await env.DB
		.prepare("UPDATE reserved SET status = 'confirmed' WHERE pi_id = ? AND status = 'reserved'")
		.bind(pi.id)
		.run();

	if (confirm.meta.changes === 0) {
		console.log("lo tengo repe");
		return Response.json({ received: true });
	}

	const { results: stockRows } = await env.DB
		.prepare(`SELECT id, nombre, peso, precio FROM stock WHERE id IN (${items.map(() => "?").join(",")})`)
		.bind(...items.map((r) => r.id))
		.all();

	const stockById = Object.fromEntries(stockRows.map((s) => [s.id, s]));
	const nowIso = new Date().toISOString();
	const pesoTotalG = items.reduce((acc, r) => acc + stockById[r.id].peso * r.qty, 0);

	console.log("creamos la order en sendcloud");
	const scRes = await fetch("https://panel.sendcloud.sc/api/v3/orders", {
		method: "POST",
		headers: {
			"Authorization": `Basic ${btoa(`${env.SENDCLOUD_PUBLIC_KEY}:${env.SENDCLOUD_PRIVATE_KEY}`)}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify([
			{
				order_id: pi.id,
				order_number: pi.id,
				order_details: {
					integration: { id: Number(env.SENDCLOUD_INTEGRATION_ID) },
					status: { code: "unshipped", message: "Unshipped" },
					order_created_at: nowIso,
					order_updated_at: nowIso,
					order_items: items.map((r) => ({
						name: stockById[r.id].nombre,
						quantity: r.qty,
						total_price: {
							value: Number(((stockById[r.id].precio * r.qty) / 100).toFixed(2)),
							currency: "EUR"
						},
						measurement: {
							weight: { value: stockById[r.id].peso / 1000, unit: "kg" }
						}
					}))
				},
				payment_details: {
					status: { code: "paid", message: "Order has been paid" },
					total_price: { value: (pi.amount / 100).toFixed(2), currency: "EUR" }
				},
				shipping_address: {
					name: `${meta.nombre} ${meta.apellidos}`.trim(),
					address_line_1: meta.direccion1,
					postal_code: meta.postal,
					city: meta.poblacion,
					// en el formulario se pide al cliente que indique un país. Me da igual lo que diga el cliente, el país va a ser España.
					country_code: "ES" 
				}
			}
		])
	});

	if (!scRes.ok) {
		console.log(`HAS PELAO: (${scRes.status}): ${await scRes.text()}`);
		return Response.json({ received: true });
	} else {
		console.log(`orden creada en Sendcloud (${pesoTotalG} g)`);
	}

	console.log(`vamos a mandar un correo automágico a ${meta.nombre} - ${meta.correo}`);
	const aws = new AwsClient({
		accessKeyId: env.AWS_ACCESS_KEY_ID,
		secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
		region: env.AWS_REGION,
		service: "ses",
	});

	const res = await aws.fetch(`https://email.${aws.region}.amazonaws.com/v2/email/outbound-emails`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			FromEmailAddress: env.TIENDA_SENDER_MAIL,
			Destination: { ToAddresses: [meta.correo] },
			Content: {
				Simple: {
					Subject: { Data: "Su pedido en la tienda de NSC-E" },
					Body: {
						Text: {
							Data: `Estimado/a ${meta.nombre}:\n\nMuchas gracias por su compra en la tienda de Nuestra Señora de la Cristiandad - España.\n\nSu pedido ha sido el siguiente:\n\n${items.map((r) => `${stockById[r.id].nombre} - x${r.qty}`).join("\n")}\n\nSi hay algún inconveniente, no dude en ponerse en contacto con nosotros respondiendo a este correo electrónico.\n\nUn saludo en Cristo.\nLa organización de NSC-E.\n\n\nRecibirá correos de seguimiento de su pedido. Tenga en cuenta que la tienda está gestionada por voluntarios. Normalmente realizamos uno o dos envíos por semana.`
						}
					}
				}
			},
		}),
	});
	if (!res.ok) {
		console.log(`HAS PELAO: ${res.headers.get("x-amzn-errortype")}`);
	}

	console.log("todo ok");
	return Response.json({ received: true });
}
