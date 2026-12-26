// The Node.js clients of the secret broker's compatibility matrix (pod/tests/smoke.py), each used
// as a developer would, with the placeholder from SMOKE_API_KEY in its usual place.
// Usage: node clients.cjs fetch|axios|stripe|stripe-default|openai <host>
// Prints what the host answered; for openai, each streamed piece with the milliseconds since the
// request ("first@120 second@3130"), so a buffered stream shows.
const [client, host] = process.argv.slice(2);
const key = process.env.SMOKE_API_KEY;

const clients = {
  async fetch() {
    const response = await fetch(`https://${host}/`, { headers: { Authorization: `Bearer ${key}` } });
    return response.text();
  },
  async axios() {
    const axios = require("axios");
    const response = await axios.get(`https://${host}/`, { headers: { Authorization: `Bearer ${key}` } });
    return response.data;
  },
  // Stripe's own HTTP client has its own agent, which ignores the proxy variables: its fetch client
  // reads them. "stripe-default" is without it, which the docs list as an exception.
  async stripe() {
    const Stripe = require("stripe");
    return balance(new Stripe(key, { host, protocol: "https", port: 443, httpClient: Stripe.createFetchHttpClient() }));
  },
  async "stripe-default"() {
    const Stripe = require("stripe");
    return balance(new Stripe(key, { host, protocol: "https", port: 443, maxNetworkRetries: 0 }));
  },
  async openai() {
    const { default: OpenAI } = require("openai");
    const openai = new OpenAI({ apiKey: key, baseURL: `https://${host}/v1` });
    const start = Date.now();
    const stream = await openai.chat.completions.create({
      model: "smoke",
      messages: [{ role: "user", content: "hello" }],
      stream: true,
    });
    const pieces = [];
    for await (const chunk of stream) {
      const content = chunk.choices[0]?.delta?.content;
      if (content) pieces.push(`${content}@${Date.now() - start}`);
    }
    return pieces.join(" ");
  },
};

async function balance(stripe) {
  return (await stripe.balance.retrieve()).object;
}

clients[client]().then(
  (out) => console.log(out),
  (error) => {
    console.error(`${client}: ${error.message}${error.cause ? ` (${error.cause.message || error.cause})` : ""}`);
    process.exit(1);
  },
);
