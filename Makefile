SHELL := /bin/bash
URL ?= http://localhost:8787
DB ?= DB

.PHONY: dev deploy db-reset db-dump test webhook-listen test-crons

dev:
	# usa la clave pública test
	sed -i -E \
		-e 's|^([[:space:]]*)(const stripe = Stripe\("pk_live_[^"]+"\);)|\1/* \2 */|' \
		-e 's|^([[:space:]]*)/\*[[:space:]]*(const stripe = Stripe\("pk_test_[^"]+"\);)[[:space:]]*\*/|\1\2|' \
		output/form_finalizar.js
	# usa la sitekey test
	sed -i \
		-e 's|<!--\(<div class="cf-turnstile".*1x00000000000000000000AA.*</div>\)-->|\1|' \
		-e 's|^\([[:space:]]*\)\(<div class="cf-turnstile".*0x4.*</div>\)|\1<!--\2-->|' \
		output/finalizar-compra.html
	wrangler dev --test-scheduled

deploy:
	# usa la clave pública live 
	sed -i -E \
		-e 's|^([[:space:]]*)/\*[[:space:]]*(const stripe = Stripe\("pk_live_[^"]+"\);)[[:space:]]*\*/|\1\2|' \
		-e 's|^([[:space:]]*)(const stripe = Stripe\("pk_test_[^"]+"\);)|\1/* \2 */|' \
		output/form_finalizar.js
	# usa la sitekey live
	sed -i \
		-e 's|^\([[:space:]]*\)\(<div class="cf-turnstile".*1x00000000000000000000AA.*</div>\)|\1<!--\2-->|' \
		-e 's|<!--\(<div class="cf-turnstile".*0x4.*</div>\)-->|\1|' \
		output/finalizar-compra.html
	wrangler deploy

test-deploy:
	# usa la clave pública test
	sed -i -E \
		-e 's|^([[:space:]]*)(const stripe = Stripe\("pk_live_[^"]+"\);)|\1/* \2 */|' \
		-e 's|^([[:space:]]*)/\*[[:space:]]*(const stripe = Stripe\("pk_test_[^"]+"\);)[[:space:]]*\*/|\1\2|' \
		output/form_finalizar.js
	# usa la sitekey test
	sed -i \
		-e 's|<!--\(<div class="cf-turnstile".*1x00000000000000000000AA.*</div>\)-->|\1|' \
		-e 's|^\([[:space:]]*\)\(<div class="cf-turnstile".*0x4.*</div>\)|\1<!--\2-->|' \
		output/finalizar-compra.html
	wrangler deploy

webhook-listen:
	stripe switch acct_1IpxiEKxW3EJJngY
	stripe listen --forward-to $(URL)/stripe_webhook --all-snapshot

# db local
db-reset:
	rm -rf .wrangler/state/v3/d1
	wrangler d1 execute $(DB) --local --file db/schema/stock.sql
	wrangler d1 execute $(DB) --local --file db/schema/pedidos_csv.sql
	wrangler d1 execute $(DB) --local --file db/schema/reserved.sql
	wrangler d1 execute $(DB) --local --file db/commands/fill.sql

db-dump:
	wrangler d1 execute $(DB) --local --command="SELECT * FROM stock; SELECT * FROM pedidos_csv; SELECT * FROM reserved;" --json

# COMPRA DE PRUEBA
test-compra:
	@PI=$$(curl -sf -X POST $(URL)/intent \
		-H "Content-Type: application/json" \
		-d '{"cf-turnstile-response":"XXXX.DUMMY.TOKEN.XXXX","nombre":"Carlos","apellidos":"Test","direccion1":"C/ Mayor 1","postal":"46001","poblacion":"Valencia","provincia":"Valencia","telefono":"600000000","correo":"test@example.com","items":[{"id":31,"qty":1}]}' \
		| jq -r '.clientSecret | split("_secret_")[0]'); \
		echo "PI creado: $$PI"; \
		stripe payment_intents confirm "$$PI" \
			--payment-method=pm_card_visa \
			--return-url="https://www.example.com" &>/dev/null
		echo "PI confirmado -> webhook payment_intent.succeeded disparado"
