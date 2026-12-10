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
# db local
db-reset:
	rm -rf .wrangler/state/v3/d1
	wrangler d1 execute $(DB) --local --file db/schema/stock.sql
	wrangler d1 execute $(DB) --local --file db/schema/pedidos_csv.sql
	wrangler d1 execute $(DB) --local --file db/schema/reserved.sql
	wrangler d1 execute $(DB) --local --file db/commands/fill.sql

db-dump:
	wrangler d1 execute $(DB) --local --command="SELECT * FROM stock; SELECT * FROM pedidos_csv; SELECT * FROM reserved;" --json

# PRUEBA ENDPOINTS
test: test-stock test-intent test-crons

test-stock:
	curl -s $(URL)/stock | jq .

CURL_INTENT = curl -s -w "\nHTTP %{http_code}\n" -X POST $(URL)/intent -H "Content-Type: application/json"
.PHONY: test-intent test-intent-413 test-intent-403 test-intent-400 test-intent-200-envio test-intent-200-gratis test-intent-409
test-intent: test-intent-413 test-intent-403 test-intent-400 test-intent-200-envio test-intent-200-gratis test-intent-409

# 1. Payload > 8192 bytes -> debe devolver 413
test-intent-413:
	@echo "--- 1. Test 413 (>8KB) ---"
	@python3 -c 'print("{\"a\":\"" + "x"*8200 + "\"}")' | $(CURL_INTENT) --data-binary @-

# 2. Fallo Turnstile (token vacío) -> debe devolver 403
test-intent-403:
	@echo "--- 2. Test 403 (Turnstile) ---"
	@$(CURL_INTENT) -d '{"cf-turnstile-response":""}'

# 3. Validaciones de formulario y carrito -> deben devolver 400
test-intent-400:
	@echo "--- 3a. Test 400 (Faltan campos) ---"
	@$(CURL_INTENT) -d '{"cf-turnstile-response":"XXXX.DUMMY.TOKEN.XXXX","nombre":"Carlos"}'
	@echo "--- 3b. Test 400 (Carrito vacío) ---"
	@$(CURL_INTENT) -d '{"cf-turnstile-response":"XXXX.DUMMY.TOKEN.XXXX","nombre":"Carlos","apellidos":"Test","direccion1":"C/ Mayor 1","postal":"46001","poblacion":"Valencia","provincia":"Valencia","telefono":"600000000","correo":"test@example.com","items":[]}'
	@echo "--- 3c. Test 400 (Cantidad > 100 o <= 0) ---"
	@$(CURL_INTENT) -d '{"cf-turnstile-response":"XXXX.DUMMY.TOKEN.XXXX","nombre":"Carlos","apellidos":"Test","direccion1":"C/ Mayor 1","postal":"46001","poblacion":"Valencia","provincia":"Valencia","telefono":"600000000","correo":"test@example.com","items":[{"id":33,"qty":101}]}'

# 4. Compra válida con envío (+500 céntimos) -> debe devolver 200 + clientSecret
test-intent-200-envio:
	@echo "--- 4. Test 200 (Con envío 5€) ---"
	@$(CURL_INTENT) -d '{"cf-turnstile-response":"XXXX.DUMMY.TOKEN.XXXX","nombre":"Carlos","apellidos":"Test","direccion1":"C/ Mayor 1","postal":"46001","poblacion":"Valencia","provincia":"Valencia","telefono":"600000000","correo":"test@example.com","items":[{"id":31,"qty":1}]}'

# 5. Compra válida >= 8 calendarios (id 33) -> envío gratis (0€) -> debe devolver 200
test-intent-200-gratis:
	@echo "--- 5. Test 200 (Envío gratis >= 8 calendarios) ---"
	@$(CURL_INTENT) -d '{"cf-turnstile-response":"XXXX.DUMMY.TOKEN.XXXX","nombre":"Carlos","apellidos":"Test","direccion1":"C/ Mayor 1","postal":"46001","poblacion":"Valencia","provincia":"Valencia","telefono":"600000000","correo":"test@example.com","items":[{"id":33,"qty":8}]}'

# 6. Sin stock suficiente -> debe devolver 409 y no descontar nada
test-intent-409:
	@echo "--- 6. Test 409 (OUT_OF_STOCK) ---"
	@$(CURL_INTENT) -d '{"cf-turnstile-response":"XXXX.DUMMY.TOKEN.XXXX","nombre":"Carlos","apellidos":"Test","direccion1":"C/ Mayor 1","postal":"46001","poblacion":"Valencia","provincia":"Valencia","telefono":"600000000","correo":"test@example.com","items":[{"id":33,"qty":29}]}'

test-crons:
	curl -s "$(URL)/__scheduled?cron=*/5+*+*+*+*"
	curl -s "$(URL)/__scheduled?cron=0+8+*/2+*+*"
	curl -s "$(URL)/__scheduled?cron=0+3+*/10+*+*"

.PHONY: test-webhook test-wh-bad-sig test-wh-not-tienda test-wh-cancel-dup test-wh-succeeded
test-webhook: test-wh-bad-sig test-wh-not-tienda test-wh-cancel-dup test-wh-succeeded

# 1. Firma inválida -> constructEventAsync lanza error (HTTP 500)
test-wh-bad-sig:
	@echo "--- 1. Test firma inválida ---"
	@curl -s -w "\nHTTP %{http_code}\n" -X POST $(URL)/stripe_webhook \
		-H "Content-Type: application/json" \
		-H "stripe-signature: t=123456789,v1=firmamala" \
		-d '{"type":"payment_intent.succeeded"}'

# 2. Evento sin metadata.tipo=tienda -> log "no es de tienda" + 200 sin tocar DB
test-wh-not-tienda:
	@echo "--- 2. Test no es de tienda ---"
	@stripe trigger payment_intent.succeeded

# 3. Cancelación + reenvío duplicado con el mismo ID -> devuelve stock solo 1 vez
test-wh-cancel-dup:
	@echo "--- 3. Test cancelación + deduplicación ---"
	@PI=$$(stripe payment_intents create --amount=1600 --currency=eur \
		-d "metadata[tipo]=tienda" \
		-d "metadata[items]=1:2,33:1" | jq -r .id); \
	echo "Creado: $$PI"; \
	wrangler d1 execute $(DB) --local --command="INSERT INTO reserved (pi_id, items, status, created_at) VALUES ('$$PI', '1:2,33:1', 'reserved', 1000);" >/dev/null; \
	stripe payment_intents cancel $$PI >/dev/null; \
	sleep 2; \
	echo "Reenviando el mismo evento desde Stripe para probar deduplicación:"; \
	EVT=$$(stripe events list --limit 1 --type payment_intent.canceled | jq -r '.data[0].id'); \
	stripe events resend $$EVT >/dev/null; \
	sleep 2; \
	wrangler d1 execute $(DB) --local --command="SELECT id, existencias FROM stock WHERE id IN (1, 33); SELECT * FROM reserved WHERE pi_id='$$PI';"

# 4. Pago completado -> inserta fila CSV en pedidos_csv y respeta comillas escapadas
test-wh-succeeded:
	@echo "--- 4. Test pago completado + CSV ---"
	@stripe trigger payment_intent.succeeded \
		--override payment_intent:metadata.tipo=tienda \
		--override payment_intent:metadata.items="1:2,33:1" \
		--override payment_intent:metadata.nombre="Carlos" \
		--override payment_intent:metadata.apellidos="Test" \
		--override 'payment_intent:metadata.direccion1=Calle "Mayor" 1' \
		--override payment_intent:metadata.postal="46001" \
		--override payment_intent:metadata.poblacion="Valencia" \
		--override payment_intent:metadata.provincia="Valencia" \
		--override payment_intent:metadata.telefono="600000000" \
		--override payment_intent:metadata.email="test@example.com"
	@sleep 2
	@wrangler d1 execute $(DB) --local --command="SELECT * FROM pedidos_csv ORDER BY created_at DESC LIMIT 1;"
