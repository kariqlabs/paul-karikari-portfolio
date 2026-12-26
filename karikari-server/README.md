# Karikari Gadgets payment server

This small Node.js server serves the storefront and routes checkout through Paystack's hosted checkout with the Mobile Money channel selected. It calculates the cart total from the shared product catalog and verifies the returned transaction on the server.

## Local setup

1. Install Node.js 20.6 or newer.
2. In this folder, copy `.env.example` to `.env`.
3. Replace `PAYSTACK_SECRET_KEY` with a Paystack **test** secret key. Never put a secret key in the HTML or share it publicly.
4. Run `npm start` and open `http://localhost:3000`.
5. Test with a Paystack-supported Ghana Mobile Money test flow.

The store and server must be deployed together so the site can call `/api/payments`. Set `APP_BASE_URL` to the store's public HTTPS address when deploying; the server sends it to Paystack as the transaction callback URL. Set `PAYSTACK_SECRET_KEY` and `PORT` as hosting environment variables; do not deploy `.env`.

Before accepting live orders, use live credentials only over HTTPS and add durable order storage and fulfillment to the client's chosen hosting/database system. This starter verifies a payment, but does not save orders or trigger delivery.
