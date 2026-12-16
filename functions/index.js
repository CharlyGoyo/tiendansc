import { handleIntent } from "./intent.js";
import { handleStock } from "./stock.js";
import { handleStripeWebhook } from "./stripe_webhook.js";
import { handleSendcloudWebhook } from "./sendcloud_webhook.js";
import { handleCron } from "./cron.js";
import { mandarCorreo } from "./chapuza.js";

const ROUTES = {
	"/intent": handleIntent,
	"/stock": handleStock,
	"/stripe_webhook": handleStripeWebhook,
	"/sendcloud_webhook": handleSendcloudWebhook
	/* "/chapuza": mandarCorreo */
};

export default {
	async fetch(request, env, ctx) {
		const { pathname } = new URL(request.url);
		const handler = ROUTES[pathname];
		if (handler) return handler(request, env, ctx);
		return new Response("Not Found", { status: 404 });
	},

	async scheduled(event, env, ctx) {
		await handleCron(event, env, ctx);
	}
};
