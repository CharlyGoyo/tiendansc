/* cambia esto */
document.addEventListener("DOMContentLoaded", () =>{
	const STORAGE_KEY = "carrito";

	const params = new URLSearchParams(window.location.search);

	/* la prod: */
	/* const stripe = Stripe("pk_live_51IpxiEKxW3EJJngYtW77X6WrSwI2SFESLn9PLKb43B467iGwhDDzSGLbmoaSUtqSo7u65m7AZkv8QUU7bPTXWDdk00QFeLeWVz"); */
	/* la test: */
	const stripe = Stripe("pk_test_51IpxiEKxW3EJJngYsyTZxA5ucZew27K0OWNvVHw99VDjmC0qzTaX008fi6tRpKE0Me3M7H00F3PAOgOwIVyVH5VR00HrqXGkaT");

	const elements = stripe.elements({
		mode: "payment",
		amount: 100,
		currency: "eur"
	});

	const paymentElement = elements.create("payment", {
		layout: {
			type: "accordion",
			defaultCollapsed: true,
			radios: "always",
			spacedAccordionItems: false
		},
		business: {
			name: "NSC-E"
		}
	});

	let cart = JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];

	const statusTxt = document.querySelector("[data-stripe-status]");
	const form = document.querySelector('[action="/intent"]');
	const submitBtn = form.querySelector('[type="submit"]') || document.querySelector(`[type="submit"][form="${form.id}"]`);

	const setStatus = (msg, color) => {
		if (!msg) {
			statusTxt.textContent = "";
			statusTxt.hidden = true;
			return;
		}
		statusTxt.textContent = msg;
		statusTxt.style.color = color;
		statusTxt.hidden = false;
		statusTxt.scrollIntoView({ behavior: "smooth", block: "center" });
	};

	setStatus("");
	paymentElement.mount("#payment-element");

	if (!form || !submitBtn) return;

	const termsCheckbox = document.querySelector('input[name="terminos"]');
	const provInput = form.querySelector('[name="provincia"]');
	const validProvs = new Set([...document.querySelectorAll("#datalist1 option")].map((o) => o.value));

	const validateFields = () => {
		provInput.setCustomValidity(validProvs.has(provInput.value) ? "" : "Elige una provincia de la lista");
		let valid = form.checkValidity();
		if (!termsCheckbox.checked) valid = false;
		if (cart.length === 0) valid = false;
		submitBtn.disabled = !valid;
		setStatus("");
	};

	form.addEventListener("input", validateFields);
	form.addEventListener("change", validateFields);
	termsCheckbox.addEventListener("change", validateFields);
	window.addEventListener("storage", (e) => {
		if (e.key === STORAGE_KEY){
			cart = JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
			validateFields();
		}
	});

	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		validateFields();
		if (submitBtn.disabled) {
			form.reportValidity();
			return;
		}

		submitBtn.disabled = true;

		const { error: submitError } = await elements.submit();
		if (submitError) {
			console.error("[elements.submit]", submitError);
			validateFields();
			return;
		}

		const payload = {
			...Object.fromEntries(new FormData(form)),
			"cf-turnstile-response": document.querySelector('[name="cf-turnstile-response"]')?.value || "",
			items: cart
		};

		try {
			const res = await fetch("/intent", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload)
			});

			const data = await res.json();
			if (!res.ok || !data?.clientSecret) {
				throw new Error(data?.error || `HTTP ${res.status}`);
			}

			if (typeof data.amount === "number") {
				await elements.update({ amount: data.amount });
			}

			const { error: confirmError } = await stripe.confirmPayment({
				elements,
				clientSecret: data.clientSecret,
				confirmParams: {
					return_url: `${window.location.origin}/finalizar-compra?success=true`
				}
			});

			if (confirmError) {
				console.error("[confirmPayment]", confirmError);
				validateFields();
				setStatus(confirmError.message || "Error al procesar el pago", "red");
				window.turnstile?.reset();
			}
		} catch (err) {
			console.error("[checkout]", err);
			validateFields();
			setStatus(err.message || "Error al procesar el pago", "red");
			window.turnstile?.reset();
		}
	});

	validateFields();
	if (params.get("redirect_status") === "succeeded" && params.get("success") === "true") {
		form.reset();
		if (termsCheckbox) termsCheckbox.checked = false;
		paymentElement.unmount();
		paymentElement.mount("#payment-element");
		localStorage.removeItem(STORAGE_KEY);
		validateFields();
		setStatus("Pago completado correctamente. Revise la bandeja de entrada de su correo electrónico.", "green");
	}
});
