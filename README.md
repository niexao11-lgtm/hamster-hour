# Hamster Hour website and shop

The website, the game, and a working shop for skin packs. Payments go through Stripe.

## Try it on your computer

1. Install Node.js (version 18 or newer) from nodejs.org.
2. Open a terminal in this folder and run `npm start`.
3. Go to http://localhost:3000. The game works. The shop stays closed until you add a Stripe key.

`npm test` checks the shop against a pretend Stripe. It uses no money.

## Open the shop in test mode

1. Make a Stripe account at stripe.com. If you are under 18, a parent or guardian needs to do this.
2. In the Stripe dashboard, stay in a sandbox (test mode) and copy the secret key. It starts with `sk_test_`.
3. Start the site with the key.
   - Mac or Linux: `STRIPE_SECRET_KEY=sk_test_... npm start`
   - Windows PowerShell: `$env:STRIPE_SECRET_KEY="sk_test_..."; npm start`
4. Buy a pack with Stripe's test card: 4242 4242 4242 4242, any future date, any three digits.

## Put it online

Use any host that runs Node.js apps and gives you HTTPS. Plain file hosting is not enough, because the shop needs `server.js`.
The start command is `npm start`. Add these settings (often called environment variables) in the host's dashboard:

| Setting | What to put |
| --- | --- |
| `STRIPE_SECRET_KEY` | Your Stripe secret key |
| `SITE_URL` | Your site's address, such as `https://yourgame.com` |
| `SUPPORT_EMAIL` | An address buyers can write to. It is shown on the site |

Buy something in test mode on the live site first. Then finish Stripe's account checks and swap in the `sk_live_` key.

**Keep the secret key secret.** Never put it in these files, on GitHub, or in a chat. If it leaks, replace it in the Stripe dashboard.

In Stripe, also turn on Settings > Business > Customer emails > Successful payments, so buyers get a receipt.

### The free way: Render

1. Make a free GitHub account, create a new repository, and upload everything inside this folder (so `package.json` is at the top).
2. Sign up at render.com with that GitHub account.
3. Click New > Web Service and pick the repository.
4. Type the name you want. It becomes part of the address, such as `your-name.onrender.com`.
5. Build command: `npm install`. Start command: `npm start`. Compute plan: Free.
6. Click deploy. The game is live, with the shop closed.
7. When Stripe is ready, add `STRIPE_SECRET_KEY` and `SUPPORT_EMAIL` under Environment. `SITE_URL` is only needed once you use your own domain.

A free Render site falls asleep after 15 quiet minutes and takes about a minute to wake up. A paid plan stays awake.

## Change prices or packs

Edit `packs.json` and restart. `cents` is the price: 299 means $2.99.

## Refunds and lost codes

- **Refund:** do it in the Stripe dashboard. The code stops working, and the skins lock again within about a day of the buyer's next visits.
- **Lost code:** find the payment in Stripe. The code is in its description and its metadata.
- **Too many devices:** a code works on 10 devices. To reset it, clear `devices` in the payment's metadata.

## Good to know

- Orders live in Stripe, so there is no database to run or back up.
- Code lookup uses Stripe Search, which can take about a minute to see a new payment and is not available to businesses in India. The buyer's own browser unlocks straight away.
- The game runs in the player's browser, so a determined cheater could unlock skins without paying. Nobody can change a price or get a real code without paying.
- Selling online can involve taxes, a refund policy and a privacy policy, with extra rules if children play. Check what applies to you before going live.
