// A local test checkout for trying a card payment by hand. No real shop, no real payment:
// the page keeps what is typed in the browser and sends it nowhere.
// Run: node docs/vault/test-shop.mjs   then open http://localhost:8842
import http from "node:http";

const PORT = Number(process.argv[2] ?? 8842);
const field = (name, autocomplete, label, extra = "") =>
  `<p><label>${label}<br><input name="${name}" autocomplete="${autocomplete}" ${extra}></label></p>`;
const page = `<!doctype html><meta charset="utf-8"><title>Test shop checkout</title>
<body style="font: 16px system-ui; max-width: 420px; margin: 40px auto">
<h1>Test shop checkout</h1><p>Total $84.20</p>
<div id="form">
${field("cardnumber", "cc-number", "Card number")}
${field("exp", "cc-exp", "Expiry", 'placeholder="MM / YY"')}
${field("cvc", "cc-csc", "Security code")}
${field("ccname", "cc-name", "Name on card")}
<button id="pay">Pay</button>
</div>
<script>
  document.getElementById("pay").addEventListener("click", () => {
    document.getElementById("form").remove();
    document.body.insertAdjacentHTML("beforeend", "<p>Thanks for your order</p>");
  });
</script>`;

http
  .createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end(page);
  })
  .listen(PORT, "127.0.0.1", () => console.log(`Test shop: http://localhost:${PORT}`));
