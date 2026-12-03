import { handleIntent } from "./intent.js";
import { handleStock } from "./stock.js";
import { handleWebhook } from "./stripe_webhook.js";
import { handleCron } from "./cron.js";

const ROUTES = {
	"/intent": handleIntent,
	"/stock": handleStock,
	"/stripe_webhook": handleWebhook,
};

export default {
	async fetch(request, env, ctx) {
		const { pathname } = new URL(request.url);
		const handler = ROUTES[pathname];
		if (handler) return handler(request, env, ctx);
	},

	async scheduled(event, env, ctx) {
		await handleCron(event, env, ctx);
	}
};
