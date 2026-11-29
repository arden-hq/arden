import http from "node:http";

export const STRIPE_DOCS_SAMPLE_TEST_KEY = "pk_test_TYooMQauvdEDq54NiTphI7jx";

const head = `<!doctype html><meta charset="utf-8"><title>Checkout</title><script src="https://js.stripe.com/v3/"></script>
<body style="font:16px sans-serif;margin:16px;max-width:520px">`;
const result = `<p id="result" role="status"></p>`;
const show = `const show = (text) => { document.getElementById("result").textContent = text; };`;

const SHAPES = {
  card: `${head}<h1>Checkout</h1><p>Total $1.00</p><label>Card<div id="card" style="border:1px solid #999;padding:10px;margin:8px 0"></div></label>${result}
<button id="pay">Pay</button><script>${show}
const stripe = Stripe(${JSON.stringify(STRIPE_DOCS_SAMPLE_TEST_KEY)});
const card = stripe.elements().create("card", { hidePostalCode: true });
card.mount("#card");
document.getElementById("pay").onclick = async () => {
  const { token, error } = await stripe.createToken(card);
  show(error ? error.message : "accepted: " + token.card.brand + " ending " + token.card.last4 + " (" + token.id.slice(0, 4) + ")");
};</script>`,
  split: `${head}<h1>Checkout</h1><p>Total $1.00</p>
<label>Card number<div id="number" style="border:1px solid #999;padding:10px;margin:8px 0"></div></label>
<label>Expiry<div id="expiry" style="border:1px solid #999;padding:10px;margin:8px 0"></div></label>
<label>Security code<div id="cvc" style="border:1px solid #999;padding:10px;margin:8px 0"></div></label>${result}
<button id="pay">Pay</button><script>${show}
const stripe = Stripe(${JSON.stringify(STRIPE_DOCS_SAMPLE_TEST_KEY)});
const elements = stripe.elements();
const number = elements.create("cardNumber");
number.mount("#number");
elements.create("cardExpiry").mount("#expiry");
elements.create("cardCvc").mount("#cvc");
document.getElementById("pay").onclick = async () => {
  const { token, error } = await stripe.createToken(number);
  show(error ? error.message : "accepted: " + token.card.brand + " ending " + token.card.last4 + " (" + token.id.slice(0, 4) + ")");
};</script>`,
  payment: `${head}<h1>Checkout</h1><p>Total $1.00</p><div id="payment" style="margin:8px 0"></div>${result}
<button id="pay">Pay</button><script>${show}
const stripe = Stripe(${JSON.stringify(STRIPE_DOCS_SAMPLE_TEST_KEY)});
const elements = stripe.elements({ mode: "payment", amount: 100, currency: "usd", paymentMethodTypes: ["card"], paymentMethodCreation: "manual" });
elements.create("payment", { fields: { billingDetails: { address: { country: "never", postalCode: "never" } } }, wallets: { applePay: "never", googlePay: "never" } }).mount("#payment");
document.getElementById("pay").onclick = () => pay().catch((error) => show(String(error?.message ?? error)));
const pay = async () => {
  const submitted = await elements.submit();
  if (submitted.error) return show(submitted.error.message);
  const { paymentMethod, error } = await stripe.createPaymentMethod({
    elements,
    params: { billing_details: { address: { country: "US", postal_code: "10001" } } }
  });
  show(error ? error.message : "accepted: " + paymentMethod.card.brand + " ending " + paymentMethod.card.last4 + " (" + paymentMethod.id.slice(0, 3) + ")");
};</script>`
};

/** @returns {Promise<Record<keyof typeof SHAPES, number>>} */
export async function serveShops() {
  const ports = {};
  for (const [shape, html] of Object.entries(SHAPES)) {
    const server = http.createServer((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(html);
    });
    ports[shape] = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
  }
  return ports;
}
