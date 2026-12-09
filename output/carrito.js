document.addEventListener("DOMContentLoaded", () => {
	const STORAGE_KEY = "carrito";
	const MAX_QTY = 30;
	const MAX_HISTORY = 10;
	const SHIPPING_EUR = 5;
	const VAT_RATE = 0.21;
	const CALENDAR_ID = 33;
	const FREE_SHIPPING_QTY = 8;
	const MOBILE_MQ = window.matchMedia("(max-width: 499.98px)");

	let stockCatalog = null;
	let stockFailed = false;
	const listeners = new Set();

	const formatEur = (n) => `${(Number.isFinite(n) ? n : 0).toFixed(2).replace(".", ",")} €`;
	const parsePrice = (v) => Math.max(0, parseFloat(String(v ?? 0).replace(",", ".")) || 0);
	const clampQty = (v, max = MAX_QTY) => Math.max(0, Math.min(MAX_QTY, Math.floor(Number(max)) || 0, parseInt(v, 10) || 0));

	const getStockItem = (id) => stockCatalog?.find((r) => String(r.id) === String(id)) || null;
	const getMaxQty = (id) => (stockFailed || !stockCatalog ? 0 : Math.min(MAX_QTY, Math.floor(Number(getStockItem(id)?.existencias)) || 0));
	const getCartTotal = (items) => items.reduce((acc, it) => acc + it.precio * it.qty, 0);
	const getCalendarQty = (items) => items.find((it) => Number(it.id) === CALENDAR_ID)?.qty ?? 0;

	const loadCart = () => {
		try {
			const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
			if (!Array.isArray(raw)) return [];
			const map = new Map();
			for (const it of raw) {
				const id = Number(it?.id);
				const existencias = Math.max(0, Math.floor(Number(it?.existencias)) || 0);
				const qty = clampQty(it?.qty, existencias || MAX_QTY);
				if (!Number.isInteger(id) || id <= 0 || qty <= 0) continue;
				const prev = map.get(id);
				map.set(id, {
					id,
					nombre: String(it.nombre || ""),
					precio: parsePrice(it.precio),
					url: String(it.url || ""),
					imagen: String(it.imagen || ""),
					existencias,
					qty: clampQty((prev?.qty || 0) + qty, existencias || MAX_QTY)
				});
			}
			return [...map.values()];
		} catch {
			return [];
		}
	};

	const saveCart = (items) => {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
		const clean = loadCart();
		localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
		updateNavbar(clean);
		return clean;
	};

	const updateNavbar = (items = loadCart()) => {
		const link = document.querySelector('nav a[href="/carrito"], nav a[href="/carrito.html"]');
		if (!link) return;
		let badge = link.querySelector("[data-carrito-navbar-total]");
		if (MOBILE_MQ.matches) return badge?.remove();
		if (!badge) {
			badge = document.createElement("span");
			badge.dataset.carritoNavbarTotal = "1";
			badge.style.cssText = "margin-left:6px;font-weight:500";
			link.appendChild(badge);
		}
		badge.textContent = formatEur(getCartTotal(items));
	};

	const reconcileStock = () => {
		if (!stockCatalog && !stockFailed) return;
		if (stockFailed) return saveCart([]);

		const current = loadCart();
		let changed = false;
		const next = [];

		for (const item of current) {
			const row = getStockItem(item.id);
			const avail = Math.max(0, Math.floor(Number(row?.existencias)) || 0);
			const qty = clampQty(item.qty, avail);
			if (!row || qty <= 0) {
				changed = true;
				continue;
			}
			const synced = {
				id: item.id,
				nombre: row.nombre ?? item.nombre,
				precio: parsePrice(row.precio ?? item.precio),
				url: row.url ?? item.url,
				imagen: row.imagen ?? item.imagen,
				existencias: avail,
				qty
			};
			if (Object.keys(synced).some((k) => synced[k] !== item[k])) changed = true;
			next.push(synced);
		}
		if (changed) saveCart(next);
	};

	// --- PÁGINA DE PRODUCTO ---
	const initProductPage = () => {
		const form = document.getElementById("form2") || document.querySelector("form[data-producto], form form, main form");
		if (!form) return;

		const sizeSelect = form.querySelector('select[name="talla"]');
		const qtyInput = form.querySelector('input[name="cantidad"]');
		const submitBtn = form.querySelector('input[type="submit"], button[type="submit"]');
		let stockMsg = null;

		if (sizeSelect) {
			stockMsg = document.createElement("p");
			stockMsg.style.cssText = "margin-top:6px;font-size:0.9rem;font-weight:500";
			sizeSelect.after(stockMsg);
		}

		const getProdId = () => sizeSelect
			? sizeSelect.options[sizeSelect.selectedIndex]?.dataset.producto?.trim() || ""
			: form.dataset.producto?.trim() || "";

		const refreshUI = () => {
			const ready = Boolean(stockCatalog || stockFailed);
			const talla = sizeSelect?.value.trim() || "";
			const maxQty = ready && (!sizeSelect || talla) ? getMaxQty(getProdId()) : 0;

			if (qtyInput) {
				qtyInput.min = "0";
				qtyInput.max = String(maxQty);
				qtyInput.value = maxQty <= 0 ? "0" : String(Math.max(1, clampQty(qtyInput.value || 1, maxQty)));
			}

			if (sizeSelect) {
				const showMsg = ready && talla;
				sizeSelect.setCustomValidity(!showMsg || maxQty > 0 ? "" : "No hay existencias.");
				if (stockMsg) {
					stockMsg.textContent = showMsg ? (maxQty > 0 ? "Hay existencias." : "No hay existencias.") : "";
					stockMsg.style.color = showMsg ? (maxQty > 0 ? "green" : "red") : "";
				}
			}

			if (submitBtn) submitBtn.disabled = maxQty <= 0 || (qtyInput ? Number(qtyInput.value) < 1 : false);
		};

		sizeSelect?.addEventListener("change", refreshUI);
		["input", "change"].forEach((ev) => qtyInput?.addEventListener(ev, () => {
			if (ev === "input" && qtyInput.value === "") return;
			const maxQty = getMaxQty(getProdId());
			const val = clampQty(qtyInput.value, maxQty);
			qtyInput.value = String(val);
			if (submitBtn) submitBtn.disabled = maxQty <= 0 || val < 1;
		}));

		form.addEventListener("submit", (e) => {
			e.preventDefault();
			const prodId = Number(getProdId());
			const maxQty = getMaxQty(prodId);
			const addQty = qtyInput ? clampQty(qtyInput.value, maxQty) : 1;
			if (!prodId || maxQty <= 0 || addQty < 1) return refreshUI();

			const row = getStockItem(prodId);
			const heading = form.querySelector("h1, h2, h3, h4")?.textContent.trim() || "";
			const talla = sizeSelect?.value.trim() || "";
			const items = loadCart();
			const existing = items.find((it) => it.id === prodId);

			const data = {
				id: prodId,
				nombre: row?.nombre || (talla ? `${heading} ${talla}`.trim() : heading),
				precio: parsePrice(row?.precio),
				url: row?.url || window.location.pathname,
				imagen: row?.imagen || document.querySelector("[data-carrusel-wrapper] img, .div3 img, .div2 img")?.getAttribute("src") || "",
				existencias: maxQty,
				qty: Math.min(maxQty, (existing?.qty || 0) + addQty)
			};

			if (existing) Object.assign(existing, data);
			else items.push(data);
			saveCart(items);
		});

		listeners.add(refreshUI);
		refreshUI();
	};

	// --- PÁGINA DE CARRITO ---
	const initCartPage = () => {
		const path = window.location.pathname.replace(/\/+$/, "");
		if (path !== "/carrito" && !path.endsWith("/carrito.html")) return;

		const table = document.querySelector("main table");
		const tbody = table?.querySelector("tbody") || table;
		const templateRow = tbody?.querySelector("tr:not(thead tr):not(tfoot tr)");
		if (!templateRow) return;

		const rowTpl = templateRow.cloneNode(true);
		const buttons = Array.from(table.querySelectorAll("tfoot button"));
		const undoBtn = buttons.find((b) => /deshacer/i.test(b.textContent)) || buttons[0];
		const redoBtn = buttons.find((b) => /rehacer/i.test(b.textContent)) || buttons[1];
		const envioEl = document.querySelector("[data-envio]");

		const totalHeading = document.querySelector("main .section1 h4");
		let totalEl = totalHeading?.querySelector("[data-carrito-subtotal-display]");
		if (totalHeading && !totalEl) {
			totalEl = document.createElement("span");
			totalEl.style.marginLeft = "8px";
			totalHeading.appendChild(totalEl);
		}

		const history = [loadCart()];
		let historyIdx = 0;

		const render = (items) => {
			tbody.querySelectorAll("tr").forEach((tr) => tr.remove());

			for (const item of items) {
				const tr = rowTpl.cloneNode(true);
				const tds = tr.querySelectorAll("td");
				const pEls = tr.querySelectorAll("p");
				const img = tr.querySelector("img");
				const link = tr.querySelector("a");
				const qtyInput = tr.querySelector('input[type="number"]');

				if (img) { img.src = item.imagen; img.alt = item.nombre; }
				if (link) { link.textContent = item.nombre; if (item.url) link.href = item.url; }
				else if (pEls[0]) pEls[0].textContent = item.nombre;

				const priceEl = (tr.querySelector('td[data-label*="Precio"]') || tds[3])?.querySelector("p") || pEls[1];
				const subEl = (tr.querySelector('td[data-label*="Subtotal"]') || tds[5])?.querySelector("p") || pEls[2];
				if (priceEl) priceEl.textContent = formatEur(item.precio);
				if (subEl) subEl.textContent = formatEur(item.precio * item.qty);

				if (qtyInput) {
					const max = stockCatalog ? getMaxQty(item.id) : Math.min(MAX_QTY, item.existencias || MAX_QTY);
					qtyInput.min = "0";
					qtyInput.max = String(max);
					qtyInput.value = String(Math.min(item.qty, max));
					qtyInput.addEventListener("change", () => {
						const qty = clampQty(qtyInput.value, max);
						commit(loadCart().map((it) => (it.id === item.id ? { ...it, qty } : it)).filter((it) => it.qty > 0));
					});
				}

				tr.querySelector("button")?.addEventListener("click", () => {
					commit(loadCart().filter((it) => it.id !== item.id));
				});

				tbody.appendChild(tr);
			}

			if (totalEl) totalEl.textContent = formatEur(getCartTotal(items));
			if (envioEl) envioEl.textContent = getCalendarQty(items) >= FREE_SHIPPING_QTY ? "Envío gratuito" : "Envío: 5€";
			if (undoBtn) undoBtn.disabled = historyIdx <= 0;
			if (redoBtn) redoBtn.disabled = historyIdx >= history.length - 1;
		};

		const commit = (nextItems, record = true) => {
			const saved = saveCart(nextItems);
			if (record) {
				history.splice(historyIdx + 1);
				history.push(structuredClone(saved));
				if (history.length > MAX_HISTORY) history.shift();
				else historyIdx++;
			}
			render(saved);
		};

		undoBtn?.addEventListener("click", () => historyIdx > 0 && commit(structuredClone(history[--historyIdx]), false));
		redoBtn?.addEventListener("click", () => historyIdx < history.length - 1 && commit(structuredClone(history[++historyIdx]), false));

		listeners.add(() => render(loadCart()));
		render(loadCart());
	};

	// --- PÁGINA DE FINALIZAR COMPRA ---
	const initCheckoutSummary = () => {
		const path = window.location.pathname.replace(/\/+$/, "");
		if (path !== "/finalizar-compra" && !path.endsWith("/finalizar-compra.html")) return;

		const tbody = document.querySelector("#div1 table tbody");
		const rows = Array.from(tbody?.querySelectorAll("tr") || []);
		if (rows.length < 4) return;

		const itemTpl = rows[0].cloneNode(true);
		const [subtotalRow, shippingRow, totalRow] = rows.slice(-3);

		const render = () => {
			rows.slice(0, -3).forEach((tr) => tr.remove());
			tbody.querySelectorAll("tr[data-dynamic]").forEach((tr) => tr.remove());

			const items = loadCart();
			const subtotal = getCartTotal(items);
			const freeShip = getCalendarQty(items) >= FREE_SHIPPING_QTY;
			const shipping = items.length ? (freeShip ? 0 : SHIPPING_EUR) : 0;
			const total = subtotal + shipping;

			for (const item of items) {
				const tr = itemTpl.cloneNode(true);
				tr.dataset.dynamic = "1";
				const [tdName, tdSub] = tr.querySelectorAll("td");
				const nameEl = tdName?.querySelector("p") || tdName;
				const subEl = tdSub?.querySelector("p") || tdSub;

				if (nameEl) nameEl.replaceChildren(item.nombre, document.createElement("br"), `x${item.qty}`);
				if (subEl) subEl.textContent = formatEur(item.precio * item.qty);
				tbody.insertBefore(tr, subtotalRow);
			}

			const subVal = subtotalRow.querySelector("td:last-child p") || subtotalRow.querySelector("td:last-child");
			const shipVal = shippingRow.querySelector("td:last-child em") || shippingRow.querySelector("td:last-child p") || shippingRow.querySelector("td:last-child");
			const totVal = totalRow.querySelector("td:last-child p") || totalRow.querySelector("td:last-child");

			if (subVal) subVal.textContent = formatEur(subtotal);
			if (shipVal) shipVal.textContent = !items.length ? formatEur(0) : freeShip ? "Envío gratuito" : `Estándar: ${formatEur(SHIPPING_EUR)}`;
			if (totVal) {
				const small = document.createElement("small");
				small.textContent = `(incluye ${formatEur(total - total / (1 + VAT_RATE))} IVA)`;
				totVal.replaceChildren(`${formatEur(total)} `, small);
			}
		};

		listeners.add(render);
		render();
	};

	updateNavbar();
	MOBILE_MQ.addEventListener("change", () => updateNavbar());
	initProductPage();
	initCartPage();
	initCheckoutSummary();

	fetch("/stock", { cache: "no-store" })
		.then((r) => (r.status === 429 ? null : r.ok ? r.json() : Promise.reject()))
		.then((data) => {
			if (!data) return;
			stockCatalog = Array.isArray(data) ? data : [];
			stockFailed = false;
			reconcileStock();
			listeners.forEach((fn) => fn());
		})
		.catch(() => {
			stockCatalog = null;
			stockFailed = true;
			reconcileStock();
			listeners.forEach((fn) => fn());
		});
});
