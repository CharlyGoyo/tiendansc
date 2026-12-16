/* CRON.JS CON INTEGRACIÓN DE PACKLINK - as of 15-12-2026 */
import Stripe from "stripe";
import { EmailMessage } from "cloudflare:email";

const CSV_HEADERS = "Referencia;Nombre del Remitente;Apellido del Remitente;Empresa Remitente;Direccion del Remitente 1;Direccion del Remitente 2;Codigo Postal Origen;Ciudad Origen;Estado Origen;Pais Origen;Telefono del Remitente;Email del Remitente;Nombre del Destinatario;Apellido del Destinatario;Empresa Destinataria;Direccion Envio 1;Direccion Envio 2;Codigo Postal Destino;Ciudad Destino;Estado Destino;Pais Destino;Telefono Destinatario;Email Destinatario;Seguro;Articulo;Valor;Ancho;Largo;Alto;Peso";

export async function handleCron(event, env) {
	if (event.cron === "*/5 * * * *") {
		/* cancela los payment intents que llevan más de 8 minutos (medio evita ataques de reserva de stock (not really pero es lo que hay. Esto y el turnstile)) */
		console.log("cancelando paymentintents despistados...");
		const stripe = new Stripe(env.STRIPE_API_KEY);
		const cutoff = Math.floor(Date.now() / 1000) - 480;

		const { data } = await stripe.paymentIntents.search({
			query: `metadata['tipo']:'tienda' AND created<${cutoff} AND -status:'succeeded' AND -status:'canceled' AND -status:'processing'`,
			limit: 100
		});

		for (const intent of data) {
			try {
				await stripe.paymentIntents.cancel(intent.id);
			} catch (err) {
				console.error(`Error cancelando ${intent.id}:`, err.message);
			}
		}
		return;
	}

	if (event.cron === "0 8 */2 * *") {
		/* correito automágico al encargado de empaquetar */
		console.log("mandando correo automágico...");
		const { results } = await env.DB
			.prepare("SELECT id, csv_row FROM pedidos_csv WHERE sent = 0 ORDER BY created_at ASC")
			.all();

		if (!results.length) return;

		const rows = results.map((r) => r.csv_row).join("\n");
		const csvBase64 = btoa(unescape(encodeURIComponent(`\uFEFF${CSV_HEADERS}\n${rows}\n`)));
		const fecha = new Date().toISOString().slice(0, 10);
		const boundary = "----=_Part_NSC_E";

		const rawMime = [
			`From: <${env.PEDIDOS_SENDER_EMAIL}>`,
			`To: <${env.PEDIDOS_RECEIVER_EMAIL}>`,
			`Subject: Pedidos tienda (${results.length}) - ${fecha}`,
			`Date: ${new Date().toUTCString()}`,
			`Message-ID: <batch.${Date.now()}@nsc-e.local>`,
			`MIME-Version: 1.0`,
			`Content-Type: multipart/mixed; boundary="${boundary}"`,
			``,
			`--${boundary}`,
			`Content-Type: text/plain; charset="utf-8"`,
			``,
			`Adjunto CSV con ${results.length} pedidos pendientes.`,
			``,
			`--${boundary}`,
			`Content-Type: text/csv; charset="utf-8"; name="pedidos_${fecha}.csv"`,
			`Content-Disposition: attachment; filename="pedidos_${fecha}.csv"`,
			`Content-Transfer-Encoding: base64`,
			``,
			csvBase64,
			`--${boundary}--`
		].join("\r\n");

		await env.EMAIL.send(
			new EmailMessage(env.PEDIDOS_SENDER_EMAIL, env.PEDIDOS_RECEIVER_EMAIL, rawMime)
		);

		await env.DB.batch(
			results.map((r) => env.DB.prepare("UPDATE pedidos_csv SET sent = 1 WHERE id = ?").bind(r.id))
		);
	}
	if (event.cron === "0 3 */10 * *") {
		/* elimina las filas csv viejas + ya enviadas de la base de datos */
		console.log("eliminando registros viejos...");
		const tenDaysAgo = Date.now() - 864_000_000;
		await env.DB.batch([
			env.DB.prepare("DELETE FROM pedidos_csv WHERE sent = 1 AND created_at <= ?").bind(tenDaysAgo),
			env.DB.prepare("DELETE FROM reserved WHERE status IN ('confirmed', 'canceled') AND created_at <= ?").bind(tenDaysAgo)
		]);
	}

}
