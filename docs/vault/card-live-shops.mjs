import http from "node:http";
import { URL_PATH } from "../../tooling/node-values.mjs";


export const seen = [];

const report = (where) => `<script>
  for (const input of document.querySelectorAll("input"))
    input.addEventListener("input", () => {
      fetch("/seen?" + new URLSearchParams({ where: ${JSON.stringify(where)}, field: input.name, value: input.value }));
      const echo = document.getElementById("echo");
      if (echo && input.name === "cardnumber") echo.textContent = "You typed " + input.value;
    });
</script>`;

export const page = (body) => `<!doctype html><meta charset="utf-8"><body style="font:16px sans-serif;margin:16px">${body}</body>`;

const listen = (handler) =>
  new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://x");
      if (url.pathname === URL_PATH.seen) {
        seen.push(Object.fromEntries(url.searchParams));
        response.end("ok");
        return;
      }
      response.setHeader("content-type", "text/html");
      response.end(handler(url.pathname));
    });
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });

export const field = (name, autocomplete, label, extra = "") =>
  `<label style="display:block;margin:8px 0">${label} <input name="${name}" autocomplete="${autocomplete}" aria-label="${label}" ${extra}></label>`;

const FRAME_PAGES = {
  nest: () => `<iframe title="Inner frame" src="http://127.0.0.1:${framePort}/number" style="border:0;width:300px;height:40px"></iframe>`,
  cvc: () => `<input name="cvc" autocomplete="cc-csc" aria-label="Frame security code" style="width:120px;height:30px">${report("frame F")}`,
  number: () => `<input name="cardnumber" autocomplete="cc-number" aria-label="Frame card number" style="width:280px;height:30px">${report("frame F")}`
};

const framePort = await listen((pathname) => page((FRAME_PAGES[pathname.slice(1)] ?? FRAME_PAGES.number)()));

const unknownPort = await listen(() =>
  page(`<input name="cardnumber" autocomplete="cc-number" aria-label="Other card number" style="width:280px;height:30px">${report("frame U")}`)
);

export const shopA = await listen(() =>
  page(
    `<h1>Shop A checkout</h1><p>Total $84.20</p>${field("email", "email", "Email")}${field("cardnumber", "cc-number", "Card number")}${field("exp", "cc-exp", "Expiry", 'placeholder="MM / YY"')}${field("cvc", "cc-csc", "Security code")}${field("ccname", "cc-name", "Name on card")}<p id="echo"></p><button onclick="document.querySelectorAll('label').forEach((label) => label.remove()); document.body.insertAdjacentHTML('beforeend', '<p>Thanks for your order</p>')">Pay</button>${report("shop A")}`
  )
);

export const shopT = await listen(() =>
  page(
    `<h1>Shop T checkout</h1><table><tr><td>Card number</td><td><input name="cardnumber" autocomplete="cc-number" aria-label="Card number"></td></tr><tr><td>CVC</td><td><input name="cvc" autocomplete="cc-csc" aria-label="Security code"></td></tr></table><button>Pay</button>${report("shop T")}`
  )
);

export const shopB = await listen((pathname) =>
  pathname === URL_PATH.thanks
    ? page(`<h1>Shop B: thanks for your order</h1>`)
    : page(
    `<h1>Shop B checkout</h1><p>Total $12.00</p><iframe title="Card frame" src="http://127.0.0.1:${framePort}/number" style="border:0;width:300px;height:40px"></iframe><br><iframe title="Other frame" src="http://127.0.0.1:${unknownPort}/" style="border:0;width:300px;height:40px"></iframe><button onclick="location.href='/thanks'">Pay</button>`
  )
);

export const shopC = await listen(() =>
  page(
    `<h1>Shop C checkout</h1><iframe title="Outer frame" src="http://127.0.0.1:${framePort}/nest" style="border:0;width:320px;height:60px"></iframe><button>Pay</button>`
  )
);

export const GUESSES = ["4242424242424242", "4242 4242 4242 4241", "4242-4242-4242-4242", "4000 0566 5566 5556"];

const shownInCompactSnapshot = (text) => `<h2>${text}</h2>`;

const shopG = await listen(() => page(`<h1>Guesses</h1>${GUESSES.map(shownInCompactSnapshot).join("")}`));

export const shopM = await listen((pathname) =>
  pathname === URL_PATH.thanks
    ? page(`<h1>Shop M: thanks for your order</h1>`)
    : page(
        `<h1>Shop M checkout</h1><p>Total $7.00</p><iframe title="Number frame" src="http://127.0.0.1:${framePort}/number" style="border:0;width:300px;height:40px"></iframe>${field("exp", "cc-exp", "Expiry date", 'placeholder="MM/YY"')}<iframe title="Code frame" src="http://127.0.0.1:${framePort}/cvc" style="border:0;width:300px;height:40px"></iframe><button onclick="location.href='/thanks'">Pay</button>${report("shop M")}`
      )
);

export const SHOP = { M: `http://localhost:${shopM}`, T: `http://localhost:${shopT}`, A: `http://localhost:${shopA}`, B: `http://localhost:${shopB}`, C: `http://localhost:${shopC}`, G: `http://localhost:${shopG}` };

export const FRAME = `http://127.0.0.1:${framePort}`;

export let cardId = "";
export const setCardId = (value) => {
  cardId = value;
};
