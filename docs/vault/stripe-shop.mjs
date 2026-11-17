// A local test shop with Stripe's real card frames, served by js.stripe.com, in Stripe test mode.
// Stripe's public sample test key from its documentation (docs.stripe.com/js/initializing): no
// account of ours, no money. Three shapes: the Card Element, the split Elements and the Payment
// Element in deferred mode. Pay asks Stripe for a token or a payment method and writes only
// "accepted: <brand> ending <last4>" or Stripe's error text.
import http from "node:http";

export const STRIPE_TEST_KEY = "pk_test_TYooMQauvdEDq54NiTphI7jx";

const head = `<!doctype html><meta charset="utf-8"><title>Checkout</title><script src="https://js.stripe.com/v3/"></script>
<body style="font:16px sans-serif;margin:16px;max-width:520px">`;
const result = `<p id="result" role="status"></p>`;
const show = `const show = (text) => { document.getElementById("result").textContent = text; };`;

const SHAPES = {
  // (a) one Card Element: number, expiry and code in one frame.
  card: `${head}<h1>Checkout</h1><p>Total $1.00</p><label>Card<div id="card" style="border:1px solid #999;padding:10px;margin:8px 0"></div></label>${result}
<button id="pay">Pay</button><script>${show}
const stripe = Stripe(${JSON.stringify(STRIPE_TEST_KEY)});
const card = stripe.elements().create("card", { hidePostalCode: true });
card.mount("#card");
document.getElementById("pay").onclick = async () => {
  const { token, error } = await stripe.createToken(card);
  show(error ? error.message : "accepted: " + token.card.brand + " ending " + token.card.last4 + " (" + token.id.slice(0, 4) + ")");
};</script>`,
  // (b) the split Elements: number, expiry and code each in its own frame.
  split: `${head}<h1>Checkout</h1><p>Total $1.00</p>
<label>Card number<div id="number" style="border:1px solid #999;padding:10px;margin:8px 0"></div></label>
<label>Expiry<div id="expiry" style="border:1px solid #999;padding:10px;margin:8px 0"></div></label>
<label>Security code<div id="cvc" style="border:1px solid #999;padding:10px;margin:8px 0"></div></label>${result}
<button id="pay">Pay</button><script>${show}
const stripe = Stripe(${JSON.stringify(STRIPE_TEST_KEY)});
const elements = stripe.elements();
const number = elements.create("cardNumber");
number.mount("#number");
elements.create("cardExpiry").mount("#expiry");
elements.create("cardCvc").mount("#cvc");
document.getElementById("pay").onclick = async () => {
  const { token, error } = await stripe.createToken(number);
  show(error ? error.message : "accepted: " + token.card.brand + " ending " + token.card.last4 + " (" + token.id.slice(0, 4) + ")");
};</script>`,
  // (c) the Payment Element in deferred mode: no client secret; billing country and postal code
  // are the shop's (generic test values), so the frame holds the card fields only.
  payment: `${head}<h1>Checkout</h1><p>Total $1.00</p><div id="payment" style="margin:8px 0"></div>${result}
<button id="pay">Pay</button><script>${show}
const stripe = Stripe(${JSON.stringify(STRIPE_TEST_KEY)});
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

/** Serves each shape on its own local port, at "/". Returns { shape: port }. */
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
